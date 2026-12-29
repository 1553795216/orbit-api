package orbit

// Preserve the original administrator value for existing installations and setup.
// The codes are identifiers, not ordered privilege levels.
const (
	superCode int64 = 1
	adminCode int64 = 2
)

func roleName(code any) string {
	switch code {
	case superCode:
		return "superadmin"
	case adminCode:
		return "admin"
	default:
		return "customer"
	}
}

func staffList(d db) Object {
	rows := d.all(`SELECT id,name,email,admin,active,created_at AS created,last_login_at AS "lastLogin"
		FROM accounts WHERE admin IN (1,2) ORDER BY admin,id`)
	for _, row := range rows {
		row["role"] = roleName(row["admin"])
		delete(row, "admin")
	}
	return Object{"rows": rows}
}

// The account lock orders writes against concurrent demotion or suspension.
// A new grant must never be usable through a session issued before the change.
func (m identity) lockAccess(d db, sid string) {
	row := d.one("SELECT admin,pass FROM accounts WHERE id=$1 AND active=1 FOR SHARE", m.uid)
	require(row != nil && roleName(row["admin"]) == m.role && row["pass"] == m.pass &&
		d.one("SELECT uid FROM sessions WHERE digest=$1 AND uid=$2 AND expires>$3", sid, m.uid, now()) != nil, 401, "权限已变更，请重新登录")
}

func (s *server) changeStaff(d db, me identity, sid, action string, b Object) Object {
	require(me.super, 403, "仅限超级管理员")
	require(verify(b["current"], me.pass), 403, "请核对你的当前密码")
	var name, encoded, role, email string
	var code, uid int64
	if action == "staff-create" || action == "staff-edit" {
		name = label(b["name"], 40)
		require(accountRE.MatchString(name), 400, "账户名须为 4 至 40 位字母、数字、横线、下划线或点")
		role = str(b["role"])
		switch role {
		case "admin":
			code = adminCode
		case "superadmin":
			code = superCode
		default:
			panic(problem{400, "请选择有效的管理员角色"})
		}
	}
	if action == "staff-create" || action == "staff-reset" {
		encoded = newPassword(b["pass"])
	}
	if action != "staff-create" {
		uid = id(b["id"])
		require(uid != me.uid, 409, "不能在这里修改自己的账户，请使用个人设置")
	}
	s.tx(d.ctx, func(tx db) {
		// Serialize the two-owner case and revalidate the actor *after* waiting.
		// A distinct, active super administrator must always remain.
		tx.exec("SELECT pg_advisory_xact_lock(728320173)")
		me.lockAccess(tx, sid)
		if name != "" {
			tx.exec("SELECT pg_advisory_xact_lock(728320171)")
			require(tx.one(`SELECT id FROM accounts WHERE lower(name)=lower($1) AND id<>$2
				UNION ALL SELECT id FROM applications WHERE lower(name)=lower($1)`, name, uid) == nil, 409, "账户名已被使用或正在申请")
		}
		if action == "staff-create" {
			uid = tx.count("INSERT INTO accounts(name,admin,pass) VALUES($1,$2,$3) RETURNING id", name, code, encoded)
			tx.audit(me.uid, action, "#"+str(uid)+" · "+name+" · "+role)
			return
		}
		row := tx.one("SELECT name,email,active,admin FROM accounts WHERE id=$1 AND admin IN (1,2) FOR UPDATE", uid)
		require(row != nil, 404, "管理员不存在")
		email = str(row["email"])
		target := "#" + str(uid) + " · " + str(row["name"])
		switch action {
		case "staff-edit":
			tx.exec("UPDATE accounts SET name=$1,admin=$2 WHERE id=$3", name, code, uid)
			target += " · " + roleName(row["admin"]) + " → " + name + " · " + role
		case "staff-access":
			active := flag(b["active"])
			require(row["active"] != active, 409, "账户状态已经变更，请刷新")
			tx.exec("UPDATE accounts SET active=$1 WHERE id=$2", active, uid)
			action = "staff-disable"
			if active == 1 {
				action = "staff-enable"
			}
		case "staff-reset":
			tx.exec("UPDATE accounts SET pass=$1,invite=NULL,expiry=NULL WHERE id=$2", encoded, uid)
		default:
			panic(problem{404, "未知操作"})
		}
		tx.exec("DELETE FROM sessions WHERE uid=$1", uid)
		tx.audit(me.uid, action, target)
	})
	s.notify(email, "你的管理员账户已由超级管理员修改。请重新登录，如有疑问请联系平台负责人。")
	return Object{"ok": true, "id": uid}
}

// Explicit allowlist for ordinary administrators. New privileged actions stay
// restricted until their request and response fields have been reviewed.
func allowOperator(action string) bool {
	switch action {
	case "key", "edit", "decide", "customer", "invite", "policy", "access", "channel", "route", "group", "membership", "pricing":
		return true
	}
	return false
}
