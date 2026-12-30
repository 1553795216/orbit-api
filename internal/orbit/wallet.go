package orbit

import (
	"time"
)

func keyLimits(b Object, rpm, expires, limit int64) (int64, int64) {
	if b["rpm"] != nil && b["rpm"] != "" {
		rpm = integer(b["rpm"], 0, limit)
	}
	if b["until"] != nil {
		expires = 0
		if b["until"] != "" {
			t, e := time.ParseInLocation(time.DateOnly, str(b["until"]), china)
			expires = t.UnixMilli() + day
			require(e == nil && expires > now(), 400, "有效期应为今天或之后的日期")
		}
	}
	return rpm, expires
}
func (s *server) key(d db, me identity, action string, b Object, uid int64) Object {
	model := str(b["model"])
	choices := s.ModelOrder
	if model != "" {
		choices = []string{model}
	}
	a := d.one(`SELECT a.id,a.self,a.active,coalesce(g.rpm,$2::bigint) rpm,
 (g.name IS NULL OR cardinality(g.models)=0 OR g.models && $3::text[]) permitted FROM accounts a
 LEFT JOIN memberships m ON m.uid=a.id LEFT JOIN customer_groups g ON g.name=m.group_name
 WHERE a.id=$1 AND a.admin=0 FOR UPDATE OF a`, uid, s.RPM, choices)
	require(a != nil, 400, "请选择客户")
	require(me.admin || a["self"] == int64(1) && a["active"] == int64(1), 403, "请联系管理员管理密钥")
	if action == "key" {
		require(a["active"] == int64(1), 400, "请选择可用客户")
		require(d.count("SELECT count(*) FROM keys WHERE uid=$1", uid) < 200, 400, "单个客户最多创建 200 把密钥")
		_, ok := s.Models[model]
		require(model == "" || ok, 400, "模型不存在")
		require(a["permitted"] == true, 400, "所选范围内没有该客户分组可用的模型")
		rpm, expires := keyLimits(b, 0, 0, a["rpm"].(int64))
		token := "sk-lc-" + secret()
		kid := d.count(`INSERT INTO keys(uid,name,digest,mask,cap,created,model,rpm,expires)
   VALUES($1,$2,$3,$4,$5,$6,nullif($7,''),$8,$9) RETURNING id`, uid, label(b["name"], 40), hash(token), "sk-lc-••••"+token[len(token)-5:], money(b["cap"]), now(), model, rpm, expires)
		d.audit(me.uid, "key", kid)
		return Object{"token": token}
	}
	kid := id(b["id"])
	k := d.one("SELECT spent,rpm,expires FROM keys WHERE uid=$1 AND id=$2 FOR UPDATE", uid, kid)
	require(k != nil, 404, "密钥不存在")
	if b["cap"] != nil {
		cap := money(b["cap"])
		held := d.count("SELECT coalesce(sum(hold),0)::bigint FROM calls WHERE kid=$1 AND hold>0", kid)
		require(cap >= k["spent"].(int64)+held, 400, "额度不能低于已用与预占合计")
		rpm, expires := keyLimits(b, k["rpm"].(int64), k["expires"].(int64), a["rpm"].(int64))
		d.exec("UPDATE keys SET cap=$1,rpm=$2,expires=$3 WHERE id=$4", cap, rpm, expires, kid)
		d.audit(me.uid, "cap", str(kid)+" · ¥"+str(b["cap"]))
	} else {
		on := flag(b["active"])
		d.exec("UPDATE keys SET active=$1 WHERE id=$2", on, kid)
		event := "disable"
		if on == 1 {
			event = "enable"
		}
		d.audit(me.uid, event, kid)
	}
	return Object{"ok": true}
}

func (d db) freeRef(ref string) {
	d.exec("SELECT pg_advisory_xact_lock(814,hashtext($1))", ref)
	require(d.one("SELECT id FROM vouchers WHERE ref=$1 AND state='open' AND expires>$2", ref, now()) == nil, 409, "该单号已有有效兑换码")
	require(d.one("SELECT ref FROM credits WHERE ref=$1", ref) == nil, 409, "该单号已经入账")
}
func (d db) credit(uid, amount, actor int64, ref string) string {
	d.freeRef(ref)
	account := d.one("SELECT id,email FROM accounts WHERE id=$1 AND admin=0 FOR UPDATE", uid)
	require(account != nil, 400, "客户不存在")
	held := d.count("SELECT coalesce(sum(hold),0)::bigint FROM calls WHERE uid=$1 AND hold>0", uid)
	d.exec("INSERT INTO credits(ref,ts,uid,amount,actor) VALUES($1,$2,$3,$4,$5)", ref, now(), uid, amount, actor)
	require(d.exec("UPDATE accounts SET balance=balance+$1 WHERE id=$2 AND balance+$1 BETWEEN $3 AND 5000000000000000", amount, uid, held) == 1, 400, "可用余额不足或余额超过 500 万")
	return str(account["email"])
}

func (s *server) mutate(d db, me identity, action string, b Object) Object {
	ok := Object{"ok": true}
	uid := me.uid
	if me.admin && str(b["uid"]) != "" {
		uid = id(b["uid"])
	}
	switch action {
	case "key", "edit":
		return s.key(d, me, action, b, uid)
	case "deposit":
		require(!me.admin, 403, "请使用客户账户提交申请")
		d.exec("SELECT id FROM accounts WHERE id=$1 FOR UPDATE", uid)
		require(d.count("SELECT count(*) FROM deposits WHERE uid=$1 AND state='open'", uid) < 5, 400, "请等待已有申请处理")
		d.exec("INSERT INTO deposits(ts,uid,amount,ref) VALUES($1,$2,$3,$4)", now(), uid, money(b["amount"]), label(b["ref"], 80))
		return ok
	case "redeem":
		require(!me.admin, 403, "仅限客户使用")
		row := d.one(`UPDATE vouchers SET state='used',updated=$1 WHERE digest=$2 AND uid=$3 AND state='open' AND expires>$1 RETURNING id,amount,issuer,ref`, now(), hash(label(b["code"], 80)), uid)
		require(row != nil, 400, "兑换码无效或已使用")
		email := d.credit(uid, row["amount"].(int64), row["issuer"].(int64), row["ref"].(string))
		d.audit(uid, "redeem", row["id"])
		return Object{"amount": row["amount"], "notify": email}
	}
	require(me.admin, 403, "仅限管理员")
	switch action {
	case "decide":
		approve := flag(b["approve"])
		d.exec("SELECT pg_advisory_xact_lock(728320171)")
		row := d.one("DELETE FROM applications WHERE id=$1 RETURNING name,pass,email,email_verified_at", id(b["id"]))
		require(row != nil, 409, "申请已经处理")
		event := "decline"
		if approve == 1 {
			if row["email"] != nil {
				newMember(d, str(row["name"]), str(row["pass"]), str(row["email"]), row["email_verified_at"].(int64))
			} else {
				d.exec("INSERT INTO accounts(name,pass,self) VALUES($1,$2,1)", row["name"], row["pass"])
			}
			event = "approve"
		}
		d.audit(me.uid, event, row["name"])
		ok["notify"] = row["email"]
	case "credit":
		amount := money(b["amount"])
		if b["debit"] == true {
			amount = -amount
		}
		ref := label(b["ref"], 80)
		ok["notify"] = d.credit(uid, amount, me.uid, ref)
		d.audit(me.uid, "adjust", str(uid)+" · "+ref+" · "+str(amount)+" nCNY")
	case "voucher":
		require(d.one("SELECT id FROM accounts WHERE id=$1 AND admin=0 AND active=1", uid) != nil, 400, "请选择可用客户")
		ref := label(b["ref"], 80)
		days := integer(b["days"], 1, 90)
		d.exec("SELECT pg_advisory_xact_lock(728320172)")
		d.freeRef(ref)
		require(d.count("SELECT count(*) FROM vouchers WHERE state='open' AND expires>$1", now()) < 100, 400, "待兑换记录已满")
		code := "orb-" + secret()
		expires := now() + days*day
		vid := d.count(`INSERT INTO vouchers(digest,tail,ref,uid,amount,created,expires,issuer)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, hash(code), code[len(code)-5:], ref, uid, money(b["amount"]), now(), expires, me.uid)
		d.audit(me.uid, "voucher", str(vid)+" · "+ref)
		return Object{"code": code, "expires": expires}
	case "revoke":
		require(d.exec("UPDATE vouchers SET state='revoked',updated=$1 WHERE id=$2 AND state='open' AND expires>$1", now(), id(b["id"])) == 1, 409, "兑换码已失效或已使用")
		d.audit(me.uid, action, b["id"])
	case "reconcile":
		confirm := flag(b["confirm"])
		state, event := "declined", "reject payment"
		if confirm == 1 {
			state, event = "paid", "credit"
		}
		row := d.one("UPDATE deposits SET state=$1,updated=$2 WHERE id=$3 AND state='open' RETURNING uid,amount,ref", state, now(), id(b["id"]))
		require(row != nil, 409, "申请已处理或不存在")
		if confirm == 1 {
			ok["notify"] = d.credit(row["uid"].(int64), row["amount"].(int64), me.uid, row["ref"].(string))
		}
		d.audit(me.uid, event, b["id"])
	case "customer", "invite":
		if action == "customer" {
			name := label(b["name"], 40)
			d.exec("SELECT pg_advisory_xact_lock(728320171)")
			require(d.one("SELECT id FROM accounts WHERE lower(name)=lower($1) UNION ALL SELECT id FROM applications WHERE lower(name)=lower($1)", name) == nil, 409, "账户名已被使用或正在申请")
			uid = d.count("INSERT INTO accounts(name) VALUES($1) RETURNING id", name)
		}
		token := secret()
		require(d.exec("UPDATE accounts SET invite=$1,expiry=$2 WHERE id=$3 AND admin=0 AND email IS NULL AND totp_secret IS NULL", hash(token), now()+day, uid) == 1, 400, "已验证账户请使用邮箱找回密码")
		d.audit(me.uid, action, uid)
		return Object{"token": token, "id": uid}
	case "policy":
		pct := integer(b["discount"], 1, 100)
		var cap, low any
		if b["dailyCap"] != nil {
			cap = optional(b["dailyCap"])
		}
		if b["low"] != nil {
			low = optional(b["low"])
		}
		require(d.exec("UPDATE accounts SET self=$1,discount=$2,dailycap=coalesce($3,dailycap),low=coalesce($4,low) WHERE id=$5 AND admin=0", flag(b["self"]), pct, cap, low, uid) == 1, 400, "客户不存在")
		d.audit(me.uid, action, str(uid)+" · "+str(pct)+"%")
	case "access":
		active := flag(b["active"])
		require(d.exec("UPDATE accounts SET active=$1 WHERE id=$2 AND admin=0", active, uid) == 1, 400, "客户不存在")
		d.exec("DELETE FROM sessions WHERE uid=$1", uid)
		event := "suspend"
		if active == 1 {
			event = "resume"
		}
		d.audit(me.uid, event, uid)
	case "review":
		count := func(k string) int64 { return integer(b[k], 0, 2000000) }
		u := Usage{count("input"), count("hit"), count("output")}
		require(u.valid(), 400, "核对数量无效")
		settle(d, label(b["id"], 40), "resolved", u, "", attempt{}, me.uid, label(b["ref"], 80))
	default:
		return s.configure(d, me, action, b)
	}
	return ok
}
