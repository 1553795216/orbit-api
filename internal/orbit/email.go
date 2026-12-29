package orbit

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math/big"
	"net/mail"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common"
	tcerr "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/errors"
	"github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/common/profile"
	ses "github.com/tencentcloud/tencentcloud-sdk-go/tencentcloud/ses/v20201002"
)

type message struct {
	To, Kind, Subject string
	Variables         Object
}

var errAuthKey = errors.New("此数据库已启用邮箱认证，请恢复原 EMAIL_AUTH 和 AUTH_SECRET 配置")

type sender interface {
	send(context.Context, message) error
}
type sendAPI interface {
	SendEmailWithContext(context.Context, *ses.SendEmailRequest) (*ses.SendEmailResponse, error)
}
type sesSender struct {
	client    sendAPI
	from      string
	templates map[string]uint64
}

func (s sesSender) send(ctx context.Context, m message) error {
	id := s.templates[m.Kind]
	if id == 0 {
		return errors.New("missing SES template")
	}
	r := ses.NewSendEmailRequest()
	r.FromEmailAddress = &s.from
	r.Subject = &m.Subject
	r.Destination = []*string{&m.To}
	r.TriggerType = common.Uint64Ptr(1)
	r.Template = &ses.Template{TemplateID: &id, TemplateData: common.StringPtr(asJSON(m.Variables))}
	_, err := s.client.SendEmailWithContext(ctx, r)
	return err
}

type emailService struct {
	key         []byte
	sender      sender
	queue       chan message
	info        Object
	notices     bool
	testMailbox bool
}

var configureEmail = configureSES

func configureSES() (*emailService, error) {
	mode := os.Getenv("EMAIL_AUTH")
	if mode == "" || mode == "off" {
		return nil, nil
	}
	key, e := hex.DecodeString(os.Getenv("AUTH_SECRET"))
	if mode != "ses" || e != nil || len(key) != 32 {
		return nil, errors.New("EMAIL_AUTH 应为 ses，AUTH_SECRET 需要 32 字节随机十六进制值")
	}
	id, sec := os.Getenv("TENCENTCLOUD_SECRET_ID"), os.Getenv("TENCENTCLOUD_SECRET_KEY")
	region, from := os.Getenv("SES_REGION"), os.Getenv("SES_FROM")
	addr, e := mail.ParseAddress(from)
	if id == "" || sec == "" || region == "" || e != nil || addr.Address != from {
		return nil, errors.New("请配置腾讯云密钥、SES_REGION 和 SES_FROM")
	}
	templates := map[string]uint64{}
	for _, name := range []string{"code", "reset", "notice"} {
		k := "SES_" + strings.ToUpper(name) + "_TEMPLATE_ID"
		if name == "notice" && os.Getenv(k) == "" {
			continue
		}
		n, err := strconv.ParseUint(os.Getenv(k), 10, 64)
		if n == 0 || err != nil {
			return nil, errors.New("请配置 " + k)
		}
		templates[name] = n
	}
	cfg := profile.NewClientProfile()
	cfg.HttpProfile.ReqTimeout = 8
	cfg.HttpProfile.Endpoint = "ses.tencentcloudapi.com"
	client, err := ses.NewClient(common.NewCredential(id, sec), region, cfg)
	if err != nil {
		return nil, errors.New("腾讯云 SES 初始化失败")
	}
	return &emailService{key: key, sender: sesSender{client, from, templates}, notices: templates["notice"] > 0,
		info: Object{"provider": "腾讯云 SES", "region": region, "from": from, "templates": templates}}, nil
}

// Dispatch asynchronously so that the HTTP response never reports mailbox existence.
func (m *emailService) start(ctx context.Context) {
	m.queue = make(chan message, 128)
	for range 4 {
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case msg := <-m.queue:
					call, cancel := context.WithTimeout(ctx, 10*time.Second)
					if err := m.sender.send(call, msg); err != nil {
						var apiErr *tcerr.TencentCloudSDKError
						if errors.As(err, &apiErr) {
							log.Printf("SES delivery failed kind=%s code=%s request=%s", msg.Kind, apiErr.GetCode(), apiErr.GetRequestId())
						} else {
							log.Printf("mail delivery failed kind=%s errorType=%T", msg.Kind, err)
						}
					}
					cancel()
				}
			}
		}()
	}
}
func (m *emailService) enqueue(msg message) {
	select {
	case m.queue <- msg:
	default:
		log.Print("mail queue full")
	}
}
func (s *server) notify(to, text string) {
	m := s.Email
	if m != nil && m.notices && to != "" {
		m.enqueue(message{to, "notice", s.platformName() + " 账户通知", Object{"message": text}})
	}
}

var domainRE = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$`)

func address(v any) string {
	a := strings.ToLower(label(v, 254))
	parsed, err := mail.ParseAddress(a)
	local, domain, _ := strings.Cut(a, "@")
	require(err == nil && parsed.Address == a && len(a) <= 254 && len(local) <= 64 && domainRE.MatchString(domain) && !strings.ContainsAny(local, "\"\\ "), 400, "请输入有效邮箱地址")
	return a
}
func (m *emailService) mac(value string) string {
	h := hmac.New(sha256.New, m.key)
	h.Write([]byte(value))
	return hex.EncodeToString(h.Sum(nil))
}
func (m *emailService) aead() cipher.AEAD {
	k := sha256.Sum256(append([]byte("orbit.totp.v1:"), m.key...))
	block, e := aes.NewCipher(k[:])
	must(e)
	g, e := cipher.NewGCMWithRandomNonce(block)
	must(e)
	return g
}
func (m *emailService) seal(aad, value string) string {
	return base64.RawURLEncoding.EncodeToString(m.aead().Seal(nil, nil, []byte(value), []byte(aad)))
}
func (m *emailService) open(aad, blob string) string {
	data, e := base64.RawURLEncoding.DecodeString(blob)
	must(e)
	plain, e := m.aead().Open(nil, nil, data, []byte(aad))
	must(e)
	return string(plain)
}

var mailBudget = redis.NewScript(`
if redis.call('exists',KEYS[1])==1 or tonumber(redis.call('get',KEYS[2]) or '0')>=20 then return 0 end
redis.call('set',KEYS[1],1,'EX',60)
if redis.call('incr',KEYS[2])==1 then redis.call('expire',KEYS[2],86400) end
return 1`)
var consumeCode = redis.NewScript(`
local value=redis.call('get',KEYS[1])
if not value then return 0 end
if value==ARGV[1] then redis.call('del',KEYS[1],KEYS[2]); return 1 end
local fails=redis.call('incr',KEYS[2])
redis.call('expire',KEYS[2],300)
if fails>=5 then redis.call('del',KEYS[1],KEYS[2]) end
return 0`)
var issueCode = redis.NewScript(`redis.call('set',KEYS[1],ARGV[1],'EX',ARGV[2]);redis.call('del',KEYS[2]);return 1`)

func (s *server) codeKey(purpose, email, binding string) string {
	return s.Scope + "otp:" + s.Email.mac(purpose+"\x00"+email+"\x00"+binding)
}
func (s *server) consume(ctx context.Context, key, code string) {
	require(s.eval(ctx, consumeCode, []string{key, key + ":fails"}, s.Email.mac(key+":"+code)) == 1, 400, "验证码或链接无效、已过期或已使用")
}
func (s *server) sendCode(d db, me identity, b Object) Object {
	to, purpose := address(b["email"]), str(b["purpose"])
	text := map[string]string{"register": "注册账户", "login": "登录账户", "bind": "绑定邮箱", "reset": "重置密码"}[purpose]
	require(text != "", 400, "验证用途无效")
	if purpose == "bind" {
		require(me.uid != 0, 401, "请先登录")
	}
	if purpose == "register" {
		allowRegistration(d, to)
	}
	s.mailQuota(d.ctx, to)
	a := d.one("SELECT id,active,admin,pass FROM accounts WHERE email=$1", to)
	ok := Object{"ok": true}
	binding := ""
	switch purpose {
	case "register", "bind":
		if a != nil || d.one("SELECT id FROM applications WHERE email=$1", to) != nil {
			return ok
		}
		if purpose == "bind" {
			binding = str(me.uid)
		}
	default:
		if a == nil || a["active"] != int64(1) || purpose == "login" && a["admin"] != int64(0) {
			return ok
		}
		binding = str(a["pass"])
	}
	s.deliverCode(d.ctx, to, purpose, binding, text)
	return ok
}
func (s *server) mailQuota(ctx context.Context, to string) {
	prefix := s.Scope + "mail:" + s.Email.mac(to)
	require(s.eval(ctx, mailBudget, []string{prefix + ":cool", prefix + ":day"}) == 1, 429, "发送过于频繁，请稍后再试")
}
func (s *server) deliverCode(ctx context.Context, to, purpose, binding, text string) {
	key := s.codeKey(purpose, to, binding)
	var token string
	var msg message
	ttl := 300
	if purpose == "reset" {
		ttl = 900
		token = secret()
		url := s.Origin + "/login#reset=" + base64.RawURLEncoding.EncodeToString([]byte(to)) + "." + token
		msg = message{to, "reset", s.platformName() + " 密码重置", Object{"url": url, "minutes": "15"}}
	} else {
		n, e := rand.Int(rand.Reader, big.NewInt(1000000))
		must(e)
		token = fmt.Sprintf("%06d", n)
		msg = message{to, "code", s.platformName() + " " + text + "验证码", Object{"code": token, "purpose": text, "minutes": "5"}}
	}
	s.eval(ctx, issueCode, []string{key, key + ":fails"}, s.Email.mac(key+":"+token), ttl)
	s.Email.enqueue(msg)
}
