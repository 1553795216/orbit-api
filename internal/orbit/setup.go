package orbit

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Only the primary runs bootstrap, inside the schema migration transaction.
func bootstrap(ctx context.Context, tx pgx.Tx) error {
	var installed, admin, accounts bool
	err := tx.QueryRow(ctx, `SELECT installed_at IS NOT NULL,
    EXISTS(SELECT 1 FROM accounts WHERE admin=1), EXISTS(SELECT 1 FROM accounts)
    FROM installation FOR UPDATE`).Scan(&installed, &admin, &accounts)
	if err != nil {
		return err
	}
	if installed {
		if !admin {
			return errors.New("已初始化的数据库缺少管理员，请恢复备份")
		}
		return nil
	}
	if !admin {
		if accounts {
			return errors.New("现有账户缺少管理员，请先检查账本")
		}
		if _, err := os.Stat("data/relay.sqlite"); !os.IsNotExist(err) {
			return errors.New("请先导入 SQLite 账本")
		}
		raw := os.Getenv("ADMIN_PASSWORD")
		if raw == "" {
			return nil
		}
		name := env("ADMIN_USERNAME", "admin")
		if !accountRE.MatchString(name) {
			return errors.New("管理员账户名格式无效")
		}
		encoded, err := password(raw, secret())
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO accounts(name,admin,pass) VALUES($1,1,$2)", name, encoded); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE installation SET installed_at=$1,token_hash=NULL,token_expires=NULL,
        site_name=CASE WHEN $2 THEN site_name ELSE 'Orbit API' END`, now(), admin)
	return err
}

// The command prints a new random secret once. No plaintext credentials in argv or logs.
func AdminCommand(ctx context.Context, args []string) (string, error) {
	if os.Getenv("RELAY_ONLY") == "1" {
		return "", errors.New("请在主节点上执行")
	}
	issue := len(args) == 1 && args[0] == "setup-token"
	reset := len(args) == 2 && args[0] == "reset-admin-password" && accountRE.MatchString(args[1])
	if !issue && !reset {
		return "", errors.New("用法：orbit setup-token 或 orbit reset-admin-password <管理员账户名>")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if os.Getenv("DATABASE_URL") == "" {
		return "", errors.New("请先配置 DATABASE_URL")
	}
	conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return "", errors.New("无法连接数据库")
	}
	defer conn.Close(context.Background())
	tx, err := conn.Begin(ctx)
	if err != nil {
		return "", errors.New("无法开始管理事务")
	}
	defer tx.Rollback(context.Background())
	value := secret()
	if issue {
		tag, e := tx.Exec(ctx, `UPDATE installation SET token_hash=$1,token_expires=$2
   WHERE installed_at IS NULL AND NOT EXISTS(SELECT 1 FROM accounts)`, hash(value), time.Now().Add(30*time.Minute).UnixMilli())
		if e != nil || tag.RowsAffected() != 1 {
			return "", errors.New("仅在主节点首次启动且尚未初始化时可领取凭证")
		}
	} else {
		encoded, e := password(value, secret())
		if e != nil {
			return "", e
		}
		var uid int64
		err = tx.QueryRow(ctx, `UPDATE accounts SET pass=$1,invite=NULL,expiry=NULL
   WHERE name=$2 AND admin IN (1,2) AND active=1 RETURNING id`, encoded, args[1]).Scan(&uid)
		if err != nil {
			return "", errors.New("请确认管理员账户名正确且账户已启用")
		}
		if _, err = tx.Exec(ctx, "DELETE FROM sessions WHERE uid=$1", uid); err != nil {
			return "", errors.New("注销会话失败")
		}
		if _, err = tx.Exec(ctx, "INSERT INTO audit(ts,actor,action,target) VALUES($1,$2,'cli-password-reset',$3)", now(), uid, args[1]); err != nil {
			return "", errors.New("写入操作记录失败")
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return "", errors.New("管理事务未提交")
	}
	return value, nil
}

// Only the primary can complete setup. A pending replica observes completion
// on its next request without adding a query to normal gateway traffic.
func (s *server) loadSite(ctx context.Context) error {
	var name string
	if err := s.pool.QueryRow(ctx, "SELECT CASE WHEN installed_at IS NULL THEN '' ELSE site_name END FROM installation").Scan(&name); err != nil {
		return err
	}
	if name != "" {
		s.siteName.Store(&name)
	}
	return nil
}

func (s *server) platformName() string {
	if name := s.siteName.Load(); name != nil {
		return *name
	}
	return "Orbit API"
}

func (s *server) setup(w http.ResponseWriter, r *http.Request, b Object, ip string) Object {
	ctx := r.Context()
	token, _ := b["token"].(string)
	digest := hash(strings.TrimSpace(token))
	d := db{ctx, s.pool}
	require(d.one("SELECT singleton FROM installation WHERE installed_at IS NULL AND token_hash=$1 AND token_expires>$2", digest, now()) != nil, 403, "安装凭证无效或已过期，请在服务器重新生成")
	if r.URL.Path == "/api/setup-email" {
		require(s.Email != nil, 400, "未启用邮箱认证")
		to := address(b["email"])
		s.mailQuota(ctx, to)
		s.deliverCode(ctx, to, "setup", digest, "验证管理员邮箱")
		return Object{"ok": true}
	}
	siteRaw, valid := b["siteName"].(string)
	require(valid, 400, "请填写平台名称")
	site := label(siteRaw, 32)
	account, _ := b["name"].(string)
	name := label(account, 40)
	require(accountRE.MatchString(name), 400, "账户名须为 4 至 40 位字母、数字、横线、下划线或点")
	raw, ok := b["pass"].(string)
	require(ok && raw == b["confirm"], 400, "两次输入的密码不一致")
	open, ok := b["registration"].(bool)
	require(ok, 400, "请选择注册策略")
	var email, contact string
	var verified any
	if strings.TrimSpace(str(b["email"])) != "" {
		to := address(b["email"])
		if s.Email == nil {
			contact = to
		} else {
			email = to
			verified = now()
		}
	}
	encoded := newPassword(raw)
	s.tx(ctx, func(tx db) {
		require(tx.exec(`UPDATE installation SET site_name=$1,contact_email=nullif($2,''),installed_at=$3,token_hash=NULL,token_expires=NULL
   WHERE installed_at IS NULL AND token_hash=$4 AND token_expires>$3 AND NOT EXISTS(SELECT 1 FROM accounts)`, site, contact, now(), digest) == 1, 409, "安装已完成或凭证已更新")
		if email != "" {
			s.consume(ctx, s.codeKey("setup", email, digest), str(b["code"]))
		}
		uid := tx.count(`INSERT INTO accounts(name,pass,admin,email,email_verified_at) VALUES($1,$2,1,nullif($3,''),$4) RETURNING id`, name, encoded, email, verified)
		tx.exec("UPDATE identity_policy SET registration=$1", open)
		tx.audit(uid, "setup", name)
		issueSession(tx, uid, ip, "setup", w)
	})
	s.siteName.Store(&site)
	return Object{"ok": true}
}
