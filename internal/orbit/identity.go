package orbit

import (
	"net/http"
	"strings"
)

const policyQuery = `SELECT registration,review,domains,blocked,default_group AS "defaultGroup" FROM identity_policy`

func allowRegistration(d db, email string) Object {
	p := d.one(policyQuery + " FOR SHARE")
	require(p["registration"] == true, 403, "暂未开放注册")
	_, domain, _ := strings.Cut(email, "@")
	matches := func(key string) bool {
		for _, v := range p[key].([]any) {
			if domain == v || strings.HasSuffix(domain, "."+str(v)) {
				return true
			}
		}
		return false
	}
	require(!matches("blocked") && (len(p["domains"].([]any)) == 0 || matches("domains")), 403, "该邮箱域名不在注册范围")
	return p
}
func domains(v any) []string {
	values := strings.FieldsFunc(strings.ToLower(str(v)), func(r rune) bool { return strings.ContainsRune(",， \r\n\t", r) })
	require(len(values) <= 100, 400, "域名列表过长")
	for _, x := range values {
		require(domainRE.MatchString(x), 400, "邮箱域名格式有误")
	}
	return append([]string{}, values...)
}
func newMember(d db, name, pass, email string, at int64) int64 {
	uid := d.count("INSERT INTO accounts(name,pass,email,email_verified_at,self) VALUES($1,$2,$3,$4,1) RETURNING id", name, pass, email, at)
	d.exec("INSERT INTO memberships(uid,group_name) SELECT $1,default_group FROM identity_policy WHERE default_group IS NOT NULL", uid)
	return uid
}
func (s *server) identitySettings(d db, me identity, b Object) Object {
	require(me.super, 403, "仅限超级管理员")
	const recentLogins = `SELECT e.ts,e.ip,e.method,e.success,a.name FROM login_events e LEFT JOIN accounts a ON e.uid=a.id ORDER BY event_id DESC LIMIT 100`
	if s.Email == nil {
		if b != nil {
			open, ok := b["registration"].(bool)
			require(ok, 400, "请选择注册策略")
			s.tx(d.ctx, func(tx db) {
				tx.exec("UPDATE identity_policy SET registration=$1", open)
				tx.audit(me.uid, "identity", "注册="+str(open))
			})
		}
		return Object{"policy": d.one("SELECT registration FROM identity_policy"), "contact": d.one("SELECT contact_email FROM installation")["contact_email"], "events": d.all(recentLogins)}
	}
	if b != nil {
		domainsAllowed, blocked := domains(b["domains"]), domains(b["blocked"])
		open, review := flag(b["registration"]) == 1, flag(b["review"]) == 1
		group := str(b["defaultGroup"])
		s.tx(d.ctx, func(tx db) {
			require(group == "" || tx.one("SELECT name FROM customer_groups WHERE name=$1", group) != nil, 400, "分组不存在")
			tx.exec("UPDATE identity_policy SET registration=$1,review=$2,domains=$3,blocked=$4,default_group=nullif($5,'')", open, review, domainsAllowed, blocked, group)
			tx.audit(me.uid, "identity", "注册="+str(open)+" 审核="+str(review)+" 分组="+group)
		})
	}
	return Object{"policy": d.one(policyQuery), "provider": s.Email.info, "events": d.all(recentLogins)}
}
func (s *server) securityState(d db, me identity, v Object) Object {
	if s.Email != nil {
		v["security"] = d.one(`SELECT email,email_verified_at "verifiedAt",totp_secret IS NOT NULL AS mfa,last_login_at "lastLogin",last_login_ip "lastIP" FROM accounts WHERE id=$1`, me.uid)
		v["logins"] = d.all("SELECT ts,ip,method,success FROM login_events WHERE uid=$1 ORDER BY event_id DESC LIMIT 10", me.uid)
	}
	return v
}
func (s *server) authAction(w http.ResponseWriter, d db, me identity, b Object, action, ip, sid string) Object {
	switch action {
	case "email-send":
		return s.sendCode(d, me, b)
	case "mfa":
		return s.completeChallenge(w, d, me, b, ip, sid)
	case "mfa-start", "mfa-disable", "email-bind":
		require(me.uid != 0, 401, "请重新登录")
		require(verify(b["pass"], me.pass), 400, "请核对当前密码")
		a := d.one(authFields+" WHERE id=$1 AND active=1 AND pass=$2", me.uid, me.pass)
		require(a != nil, 401, "请重新登录")
		if action == "mfa-start" {
			require(a["totp_secret"] == nil, 409, "已开启双重验证")
			return s.challenge(d, a, "enroll", sid)
		}
		target, old := "", str(a["email"])
		if action == "email-bind" {
			target = address(b["email"])
			s.consume(d.ctx, s.codeKey("bind", target, str(me.uid)), str(b["code"]))
		} else {
			require(a["totp_secret"] != nil, 403, "无法关闭双重验证")
		}
		s.tx(d.ctx, func(tx db) {
			current := lockAccount(tx, me.uid)
			require(sameCredentials(current, a), 401, "请重新登录")
			if current["totp_secret"] != nil {
				s.verifyFactor(tx, current, str(b["factor"]))
			}
			if action == "email-bind" {
				lockRegistration(tx, target)
				tx.exec("UPDATE accounts SET email=$1,email_verified_at=$2,invite=NULL,expiry=NULL WHERE id=$3", target, now(), me.uid)
			} else {
				tx.exec("UPDATE accounts SET totp_secret=NULL,totp_step=NULL WHERE id=$1", me.uid)
				tx.exec("DELETE FROM recovery_codes WHERE uid=$1", me.uid)
			}
			tx.exec("DELETE FROM sessions WHERE uid=$1 AND digest<>$2", me.uid, sid)
			tx.audit(me.uid, action, me.uid)
		})
		s.notify(old, "账户安全设置已修改，如非本人操作请立即联系管理员。")
		return Object{"ok": true}
	case "apply":
		to := address(b["email"])
		pass := newPassword(b["pass"])
		s.consume(d.ctx, s.codeKey("register", to, ""), str(b["code"]))
		name := "user-" + secret()[:12]
		pending := false
		s.tx(d.ctx, func(tx db) {
			lockRegistration(tx, to)
			p := allowRegistration(tx, to)
			pending = p["review"] == true
			if pending {
				require(tx.count("SELECT count(*) FROM applications") < 1000, 429, "申请队列已满")
				tx.exec("INSERT INTO applications(name,pass,email,purpose,ts,email_verified_at) VALUES($1,$2,$3,$4,$5,$5)", name, pass, to, label(b["purpose"], 200), now())
			} else {
				uid := newMember(tx, name, pass, to, now())
				s.issueSession(tx, uid, ip, "register", w)
			}
		})
		return Object{"pending": pending}
	case "password-reset":
		to := address(b["email"])
		pass := newPassword(b["pass"])
		a := d.one(authFields+" WHERE email=$1 AND active=1", to)
		s.consume(d.ctx, s.codeKey("reset", to, str(a["pass"])), str(b["token"]))
		s.tx(d.ctx, func(tx db) {
			require(tx.exec("UPDATE accounts SET pass=$1,invite=NULL,expiry=NULL WHERE id=$2 AND pass=$3 AND email=$4 AND active=1", pass, a["id"], a["pass"], to) == 1, 400, "链接已失效")
			tx.exec("DELETE FROM sessions WHERE uid=$1", a["id"])
			tx.audit(a["id"].(int64), "password-reset", a["id"])
		})
		s.notify(to, "登录密码已重置，其他设备已退出登录。")
		return Object{"ok": true}
	}
	panic(problem{404, "接口不存在"})
}
func lockRegistration(d db, email string) {
	d.exec("SELECT pg_advisory_xact_lock(728320171)")
	require(d.one("SELECT id FROM accounts WHERE email=$1 UNION ALL SELECT id FROM applications WHERE email=$1", email) == nil, 409, "邮箱不可用，请登录或联系管理员")
}

const authFields = "SELECT id,pass,name,admin,email,totp_secret,totp_step,last_login_ip FROM accounts"

func (s *server) loginNotice(a Object, ip string) {
	if old := str(a["last_login_ip"]); old != "" && old != ip {
		s.notify(str(a["email"]), "账户已从新的 IP 地址 "+ip+" 登录，如非本人操作请立即重置密码并核查密钥。")
	}
}

func lockAccount(d db, uid int64) Object {
	a := d.one(authFields+" WHERE id=$1 AND active=1 FOR UPDATE", uid)
	require(a != nil, 401, "请重新登录")
	return a
}
func sameCredentials(a, b Object) bool {
	return a["admin"] == b["admin"] && a["name"] == b["name"] && a["pass"] == b["pass"] && a["totp_secret"] == b["totp_secret"] && a["email"] == b["email"]
}
func recordLogin(d db, uid any, ip, method string, success bool) {
	d.exec("INSERT INTO login_events(uid,ts,ip,method,success) VALUES($1,$2,$3,$4,$5)", uid, now(), ip, method, success)
}
func (s *server) issueSession(d db, uid int64, ip, method string, w http.ResponseWriter) {
	token := secret()
	d.exec("UPDATE accounts SET last_login_at=$1,last_login_ip=$2 WHERE id=$3", now(), ip, uid)
	recordLogin(d, uid, ip, method, true)
	d.exec("INSERT INTO sessions(digest,uid,expires) VALUES($1,$2,$3)", hash(token), uid, now()+day/2)
	s.setSessionCookie(w, token)
}
func (s *server) signIn(w http.ResponseWriter, d db, b Object, ip string) Object {
	var a Object
	method := "password"
	if s.Email == nil {
		a = d.one(authFields+" WHERE name=$1 AND active=1", label(b["name"], 40))
	} else if b["email"] != nil {
		email := address(b["email"])
		s.hit(d.ctx, "login:"+email, 10)
		a = d.one(authFields+" WHERE email=$1 AND active=1", email)
		if b["code"] != nil {
			method = "code"
			s.consume(d.ctx, s.codeKey("login", email, str(a["pass"])), str(b["code"]))
			require(a != nil && a["admin"] == int64(0), 401, "请使用密码登录")
		}
	} else {
		name := label(b["name"], 40)
		s.hit(d.ctx, "login:"+name, 10)
		a = d.one(authFields+" WHERE name=$1 AND active=1 AND email IS NULL", name)
	}
	if method == "password" && !verify(b["pass"], str(a["pass"])) {
		recordLogin(d, a["id"], ip, method, false)
		panic(problem{401, "登录信息不正确或账户已停用"})
	}
	if a["totp_secret"] != nil {
		require(s.Email != nil, 403, "请检查认证服务配置")
		return s.challenge(d, a, method, "")
	}
	s.tx(d.ctx, func(tx db) {
		uid := a["id"].(int64)
		require(sameCredentials(lockAccount(tx, uid), a), 401, "请重新登录")
		s.issueSession(tx, uid, ip, method, w)
	})
	if s.Email == nil {
		return Object{"ok": true}
	}
	s.loginNotice(a, ip)
	return Object{"bind": a["email"] == nil}
}
