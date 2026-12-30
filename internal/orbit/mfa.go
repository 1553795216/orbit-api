package orbit

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"net/http"
	"strings"
	"time"

	"github.com/pquerna/otp/totp"
	"github.com/redis/go-redis/v9"
)

// Password and OTP checks never create a session until this challenge succeeds.
type mfaTicket struct {
	UID                                 int64
	Marker, Enrollment, Method, Session string
}

func (s *server) marker(a Object) string {
	return s.Email.mac(asJSON([]any{a["id"], a["pass"], a["email"], a["totp_secret"], a["admin"]}))
}
func (s *server) challenge(d db, a Object, method, sid string) Object {
	token := secret()
	id := s.Scope + "mfa:" + hash(token)
	ticket := mfaTicket{UID: a["id"].(int64), Marker: s.marker(a), Method: method, Session: sid}
	result := Object{"challenge": token}
	if a["totp_secret"] == nil {
		key, e := totp.Generate(totp.GenerateOpts{Issuer: s.platformName(), AccountName: str(a["name"])})
		must(e)
		img, e := key.Image(220, 220)
		must(e)
		var buf bytes.Buffer
		must(png.Encode(&buf, img))
		ticket.Enrollment = key.Secret()
		result["secret"] = key.Secret()
		result["qr"] = "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
	}
	must(s.redis.Set(d.ctx, id, s.Email.seal(id, asJSON(ticket)), 5*time.Minute).Err())
	return result
}

var readChallenge = redis.NewScript(`
local v=redis.call('get',KEYS[1])
if not v then return '' end
local n=redis.call('incr',KEYS[2])
redis.call('expire',KEYS[2],300)
if n>5 then return '' end
return v`)

func (s *server) completeChallenge(w http.ResponseWriter, d db, me identity, b Object, ip, sid string) Object {
	key := s.Scope + "mfa:" + hash(label(b["challenge"], 128))
	blob, e := readChallenge.Run(d.ctx, s.redis, []string{key, key + ":tries"}).Text()
	require(e == nil && blob != "", 400, "登录验证已过期，请重新开始")
	var t mfaTicket
	must(json.Unmarshal([]byte(s.Email.open(key, blob)), &t))
	if t.Method == "enroll" {
		require(me.uid == t.UID && sid == t.Session, 401, "请重新登录")
	}
	result := Object{}
	var account Object
	ok := false
	defer func() {
		if !ok {
			recordLogin(d, t.UID, ip, "mfa", false)
		}
	}()
	s.tx(d.ctx, func(tx db) {
		a := lockAccount(tx, t.UID)
		account = a
		require(s.marker(a) == t.Marker, 401, "账户已变更，请重新登录")
		if t.Enrollment != "" {
			a["totp_secret"] = s.Email.seal(str(t.UID), t.Enrollment)
			require(len(str(b["factor"])) == 6, 400, "请输入 6 位动态口令")
		}
		s.verifyFactor(tx, a, str(b["factor"]))
		// Two simultaneous valid factors must not mint two sessions from one challenge.
		used, err := s.redis.Del(d.ctx, key, key+":tries").Result()
		require(err == nil && used == 2, 400, "登录验证已过期，请重新开始")
		if t.Enrollment != "" {
			tx.exec("UPDATE accounts SET totp_secret=$1,invite=NULL,expiry=NULL WHERE id=$2", a["totp_secret"], t.UID)
			codes := make([]string, 8)
			for i := range codes {
				codes[i] = secret()[:16]
				tx.exec("INSERT INTO recovery_codes(uid,digest) VALUES($1,$2)", t.UID, s.Email.mac(codes[i]))
			}
			tx.exec("DELETE FROM sessions WHERE uid=$1 AND digest<>$2", t.UID, t.Session)
			tx.audit(t.UID, "mfa-enable", t.UID)
			result["recovery"] = codes
		}
		if t.Method != "enroll" {
			s.issueSession(tx, t.UID, ip, t.Method+"+mfa", w)
			result["bind"] = a["email"] == nil
		}
	})
	ok = true
	if t.Method != "enroll" {
		s.loginNotice(account, ip)
	}
	return result
}
func (s *server) verifyFactor(d db, a Object, code string) {
	uid := a["id"].(int64)
	code = strings.TrimSpace(code)
	const invalid = "动态口令或恢复码无效，请等待下一组口令后重试"
	if len(code) == 16 {
		require(d.exec("DELETE FROM recovery_codes WHERE uid=$1 AND digest=$2", uid, s.Email.mac(code)) == 1, 400, invalid)
		d.audit(uid, "mfa-recovery", uid)
		return
	}
	secret := s.Email.open(str(uid), str(a["totp_secret"]))
	step := time.Now().Unix() / 30
	previous, _ := a["totp_step"].(int64)
	for _, n := range []int64{step, step - 1, step + 1} {
		if n <= previous {
			continue
		}
		expected, e := totp.GenerateCode(secret, time.Unix(n*30, 0))
		must(e)
		if expected == code {
			d.exec("UPDATE accounts SET totp_step=$1 WHERE id=$2", n, uid)
			return
		}
	}
	panic(problem{400, invalid})
}
