package orbit

import (
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"

	"golang.org/x/crypto/scrypt"
)

func password(pass, salt string) (string, error) {
	length := len(utf16.Encode([]rune(pass)))
	if length < 12 || length > 128 {
		return "", errors.New("密码长度须为 12 至 128 位")
	}
	k, e := scrypt.Key([]byte(pass), []byte(salt), 32768, 8, 1, 64)
	return salt + ":" + hex.EncodeToString(k), e
}
func newPassword(v any) string {
	raw, _ := v.(string)
	p, e := password(raw, secret())
	require(e == nil, 400, "密码长度须为 12 至 128 位")
	return p
}
func verify(v any, stored string) bool {
	raw, _ := v.(string)
	salt, _, _ := strings.Cut(stored, ":")
	derived, e := password(raw, salt)
	return e == nil && stored != "" && subtle.ConstantTimeCompare([]byte(derived), []byte(stored)) == 1
}
func label(v any, n int) string {
	s, _ := v.(string)
	s = strings.TrimSpace(s)
	require(s != "" && len(utf16.Encode([]rune(s))) <= n && strings.IndexFunc(s, unicode.IsControl) < 0, 400, "请填写有效名称或单号")
	return s
}
func integer(v any, low, high int64) int64 {
	n, e := strconv.ParseInt(str(v), 10, 64)
	require(e == nil && n >= low && n <= high, 400, "整数参数超出范围")
	return n
}
func id(v any) int64 { return integer(v, 1, 9007199254740991) }
func flag(v any) int64 {
	b, ok := v.(bool)
	require(ok, 400, "请指定启用状态")
	if b {
		return 1
	}
	return 0
}

var amountRE = regexp.MustCompile(`^[0-9]{1,7}(\.[0-9]{1,2})?$`)
var costRE = regexp.MustCompile(`^[0-9]{1,6}(\.[0-9]{1,9})?$`)

func nano(raw string) int64 {
	whole, part, _ := strings.Cut(raw, ".")
	return integer(whole+part+strings.Repeat("0", 9-len(part)), 0, 9007199254740991)
}
func actual(v any) int64 {
	raw := str(v)
	require(costRE.MatchString(raw), 400, "成本请输入非负元金额，最多 9 位小数")
	return nano(raw)
}
func money(v any) int64 {
	raw := str(v)
	require(amountRE.MatchString(raw), 400, "金额最多两位小数")
	n := nano(raw)
	require(n > 0 && n <= 1e15, 400, "金额须在 0.01 至 100 万元之间")
	return n
}
func optional(v any) int64 {
	if str(v) == "" || str(v) == "0" {
		return 0
	}
	return money(v)
}

type identity struct {
	uid, discount, rpm, concurrency int64
	name, pass, group, role         string
	admin, super, self              bool
	models                          []string
}

func (d db) identity(s *server, sid string) identity {
	m := identity{discount: 100, rpm: s.RPM, concurrency: s.Concurrency}
	a := d.one(`SELECT a.id,a.name,a.pass,a.admin,a.self,least(a.discount,coalesce(g.discount,100)) discount,
 coalesce(g.rpm,$3::bigint) rpm,coalesce(g.concurrency,$4::bigint) slots,coalesce(g.name,'') groupname,g.models
 FROM accounts a JOIN sessions ss ON ss.uid=a.id
 LEFT JOIN memberships m ON m.uid=a.id LEFT JOIN customer_groups g ON g.name=m.group_name
 WHERE ss.digest=$1 AND ss.expires>$2 AND a.active=1`, sid, now(), s.RPM, s.Concurrency)
	if a != nil {
		m.uid = a["id"].(int64)
		m.name = a["name"].(string)
		m.pass = str(a["pass"])
		m.role = roleName(a["admin"])
		m.super = m.role == "superadmin"
		m.admin = m.super || m.role == "admin"
		m.self = a["self"] == int64(1)
		m.discount = a["discount"].(int64)
		m.rpm = a["rpm"].(int64)
		m.concurrency = a["slots"].(int64)
		m.group = a["groupname"].(string)
		if list, ok := a["models"].([]any); ok {
			for _, v := range list {
				m.models = append(m.models, str(v))
			}
		}
	}
	return m
}

const cookieName = "__Host-lc"

var accountRE = regexp.MustCompile(`^[a-zA-Z0-9_.-]{4,40}$`)

func (s *server) console(w http.ResponseWriter, r *http.Request, action string, b Object, ip string) Object {
	ctx := r.Context()
	d := db{ctx, s.pool}
	token := ""
	if c, e := r.Cookie(cookieName); e == nil {
		token = c.Value
	}
	sid := hash(token)
	me := d.identity(s, sid)
	if s.Email != nil {
		switch action {
		case "login", "apply", "email-send", "password-reset", "email-bind", "mfa", "mfa-start", "mfa-disable":
			return s.authAction(w, d, me, b, action, ip, sid)
		case "auth-config":
			return d.one("SELECT registration,review FROM identity_policy")
		}
	}
	switch action {
	case "identity-options", "identity-policy":
		if action == "identity-options" {
			b = nil
		}
		return s.identitySettings(d, me, b)
	case "catalog":
		return s.catalog(d, me)
	case "status":
		return s.status(d)
	case "state":
		if me.uid == 0 {
			return Object{}
		}
		return s.securityState(d, me, s.state(d, me))
	case "login", "logout", "apply", "activate", "password":
		return s.session(w, d, me, action, b, sid)
	}
	require(me.uid > 0, 401, "请重新登录")
	switch action {
	case "staff":
		require(me.super, 403, "仅限超级管理员")
		return staffList(d)
	case "staff-create", "staff-edit", "staff-reset", "staff-access":
		return s.changeStaff(d, me, sid, action, b)
	case "history":
		return history(d, me, b)
	}
	if me.admin {
		switch action {
		case "operations":
			require(me.super, 403, "仅限超级管理员")
			return operations(d, b)
		case "attempts":
			return Object{"rows": d.all("SELECT channel,ts,ms,status,result FROM attempts WHERE request=$1 ORDER BY rowid", label(b["id"], 40))}
		case "sync":
			require(me.super, 403, "仅限超级管理员")
			channel := str(b["id"])
			require(s.Channels[channel].balanceURL != "", 400, "该渠道未配置余额查询")
			ok := s.syncBalance(ctx, channel)
			event := "balance"
			if !ok {
				event = "balance failed"
			}
			d.audit(me.uid, event, channel)
			require(ok, 502, "未能获取人民币余额，已保留上次结果")
			return Object{"ok": true}
		}
	}
	var result Object
	s.tx(ctx, func(tx db) {
		if me.admin {
			require(me.super || allowOperator(action), 403, "仅限超级管理员")
			me.lockAccess(tx, sid)
		}
		result = s.mutate(tx, me, action, b)
	})
	if _, has := result["notify"]; has {
		msg := "账户充值已到账，请在控制台查看资金明细。"
		if action == "decide" {
			msg = "开户申请未通过，如有疑问请联系管理员。"
			if b["approve"] == true {
				msg = "开户申请已通过，请登录 " + s.platformName() + "。"
			}
		} else if action == "credit" && b["debit"] == true {
			msg = "账户已办理退款扣减，请在控制台查看资金明细。"
		}
		s.notify(str(result["notify"]), msg)
		delete(result, "notify")
	}
	return result
}
func (s *server) session(w http.ResponseWriter, d db, me identity, action string, b Object, sid string) Object {
	ok := Object{"ok": true}
	var pass, name, stored string
	var uid int64
	var loginRole any
	switch action {
	case "login":
		name = label(b["name"], 40)
		a := d.one("SELECT id,pass,active,admin FROM accounts WHERE name=$1", name)
		stored = str(a["pass"])
		loginRole = a["admin"]
		require(verify(b["pass"], stored) && a["active"] == int64(1), 401, "登录信息不正确或账户已停用")
		uid = a["id"].(int64)
	case "password":
		require(me.uid > 0, 401, "请重新登录")
		require(verify(b["old"], me.pass), 400, "当前密码不正确")
		uid = me.uid
		pass = newPassword(b["pass"])
	case "apply":
		name = label(b["name"], 40)
		require(accountRE.MatchString(name), 400, "账户名须为 4 至 40 位字母、数字、横线、下划线或点")
		pass = newPassword(b["pass"])
	case "activate":
		pass = newPassword(b["pass"])
	}
	token := secret()
	s.tx(d.ctx, func(tx db) {
		switch action {
		case "apply":
			require(tx.one("SELECT registration FROM identity_policy FOR SHARE")["registration"] == true, 403, "暂未开放注册")
			tx.exec("SELECT pg_advisory_xact_lock(728320171)")
			require(tx.one("SELECT id FROM accounts WHERE lower(name)=lower($1)", name) == nil, 409, "该账户名已被使用")
			require(tx.count("SELECT count(*) FROM applications") < 1000, 429, "申请队列已满")
			tx.exec("INSERT INTO applications(name,pass,purpose,ts) VALUES($1,$2,$3,$4)", name, pass, label(b["purpose"], 200), now())
			return
		case "login":
			require(tx.one("SELECT id FROM accounts WHERE id=$1 AND pass=$2 AND active=1 AND admin=$3 AND name=$4 FOR UPDATE", uid, stored, loginRole, name) != nil, 401, "请重新登录")
			if loginRole == superCode || loginRole == adminCode {
				tx.exec("UPDATE accounts SET last_login_at=$1 WHERE id=$2", now(), uid)
			}
		case "logout":
			tx.exec("DELETE FROM sessions WHERE digest=$1", sid)
			return
		case "activate":
			a := tx.one("UPDATE accounts SET pass=$1,invite=NULL,expiry=NULL WHERE invite=$2 AND expiry>$3 AND active=1 AND admin=0 AND email IS NULL AND totp_secret IS NULL RETURNING id", pass, hash(str(b["token"])), now())
			require(a != nil, 400, "邀请链接已过期或已使用")
			uid = a["id"].(int64)
		case "password":
			require(tx.exec("UPDATE accounts SET pass=$1 WHERE id=$2 AND pass=$3 AND active=1", pass, uid, me.pass) == 1, 401, "请重新登录")
		}
		if action == "password" || action == "activate" {
			tx.exec("DELETE FROM sessions WHERE uid=$1", uid)
		}
		tx.exec("INSERT INTO sessions(digest,uid,expires) VALUES($1,$2,$3)", hash(token), uid, now()+day/2)
	})
	if action != "apply" {
		age := 43200
		if action == "logout" {
			age = -1
		}
		http.SetCookie(w, &http.Cookie{Name: cookieName, Value: token, Path: "/", MaxAge: age, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode})
	}
	return ok
}
