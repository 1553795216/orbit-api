package orbit

import (
	"context"
	_ "embed"
	"errors"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed schema.sql
var schema string

type queryer interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}
type db struct {
	ctx context.Context
	q   queryer
}

func (d db) exec(sql string, args ...any) int64 {
	t, e := d.q.Exec(d.ctx, sql, args...)
	must(e)
	return t.RowsAffected()
}
func (d db) all(sql string, args ...any) []Object {
	rows, e := d.q.Query(d.ctx, sql, args...)
	must(e)
	out, e := pgx.CollectRows(rows, pgx.RowToMap)
	must(e)
	if out == nil {
		return []Object{}
	}
	return out
}
func (d db) one(sql string, args ...any) Object {
	r := d.all(sql, args...)
	if len(r) == 0 {
		return nil
	}
	return r[0]
}
func (d db) count(sql string, args ...any) int64 {
	var n int64
	must(d.q.QueryRow(d.ctx, sql, args...).Scan(&n))
	return n
}
func (d db) audit(uid int64, action string, target any) {
	d.exec("INSERT INTO audit(ts,actor,action,target) VALUES($1,$2,$3,$4)", now(), uid, action, str(target))
}

// Abort on any query error. The HTTP boundary translates these errors after rollback.
func (s *server) tx(ctx context.Context, fn func(db)) {
	t, e := s.pool.Begin(ctx)
	must(e)
	defer t.Rollback(context.Background())
	fn(db{ctx, t})
	must(t.Commit(ctx))
}
func initialize(ctx context.Context, pool *pgxpool.Pool, c config) (*pgx.Conn, error) {
	// Hold the same session locks as v1 so that offline migrations cannot race requests.
	conn, e := pgx.ConnectConfig(ctx, pool.Config().ConnConfig.Copy())
	if e != nil {
		return nil, e
	}
	ready := false
	defer func() {
		if !ready {
			conn.Close(context.Background())
		}
	}()
	lock := func(query string) bool {
		var ok bool
		return conn.QueryRow(ctx, query).Scan(&ok) == nil && ok
	}
	if !c.Replica && !lock("SELECT pg_try_advisory_lock(728320170)") {
		return nil, errors.New("已有管理进程")
	}
	exclusive := !c.Replica && lock("SELECT pg_try_advisory_lock(728320169)")
	if !exclusive && !lock("SELECT pg_try_advisory_lock_shared(728320169)") {
		return nil, errors.New("账本未就绪")
	}
	if !c.Replica {
		ddl, e := os.ReadFile("postgres.sql")
		if e != nil {
			return nil, e
		}
		tx, e := conn.Begin(ctx)
		if e != nil {
			return nil, e
		}
		defer tx.Rollback(context.Background())
		if _, e = tx.Exec(ctx, string(ddl)+"\n"+schema); e != nil {
			return nil, e
		}
		// Invalidate pre-MFA sessions once and never silently downgrade an enabled database.
		if c.Email != nil {
			tag, err := tx.Exec(ctx, "INSERT INTO identity_policy(fingerprint) VALUES($1) ON CONFLICT DO NOTHING", c.Email.mac("orbit:auth:v1"))
			if err != nil {
				return nil, err
			}
			if tag.RowsAffected() == 1 {
				if _, err = tx.Exec(ctx, "DELETE FROM sessions"); err != nil {
					return nil, err
				}
			}
		}
		var keyCheck string
		if e = tx.QueryRow(ctx, "SELECT coalesce((SELECT fingerprint FROM identity_policy),'')").Scan(&keyCheck); e != nil {
			return nil, e
		}
		if keyCheck != "" && (c.Email == nil || keyCheck != c.Email.mac("orbit:auth:v1")) {
			return nil, errAuthKey
		}
		var existing bool
		if e = tx.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM accounts WHERE admin=1)").Scan(&existing); e != nil {
			return nil, e
		}
		if !existing {
			if _, err := os.Stat("data/relay.sqlite"); !os.IsNotExist(err) {
				return nil, errors.New("请先导入 SQLite 账本")
			}
			p, e := password(os.Getenv("ADMIN_PASSWORD"), secret())
			if e != nil {
				return nil, e
			}
			if _, e = tx.Exec(ctx, "INSERT INTO accounts(name,admin,pass) VALUES('admin',1,$1)", p); e != nil {
				return nil, e
			}
		}
		for i, id := range c.IDs {
			if _, e = tx.Exec(ctx, "INSERT INTO channels(id,name,priority,low) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", id, c.Channels[id].Name, (i+1)*10, 100000000000); e != nil {
				return nil, e
			}
		}
		if exclusive {
			if _, e = tx.Exec(ctx, "UPDATE calls SET state='review' WHERE state='pending'"); e != nil {
				return nil, e
			}
		}
		if e = tx.Commit(ctx); e != nil {
			return nil, e
		}
		if exclusive {
			if !lock("SELECT pg_try_advisory_lock_shared(728320169)") || !lock("SELECT pg_advisory_unlock(728320169)") {
				return nil, errors.New("锁切换失败")
			}
		}
	}
	if !lock("SELECT to_regclass('route_rules') IS NOT NULL AND EXISTS(SELECT 1 FROM accounts WHERE admin=1)") {
		return nil, errors.New("请先启动 Go 主节点")
	}
	ready = true
	return conn, nil
}
func openPool(ctx context.Context, c config) (*pgxpool.Pool, error) {
	addr := os.Getenv("DATABASE_URL")
	cfg, e := pgxpool.ParseConfig(addr)
	if addr == "" || e != nil {
		return nil, errors.New("DATABASE_URL 无效")
	}
	cfg.MaxConns = int32(c.Pool)
	cfg.ConnConfig.ConnectTimeout = 5 * time.Second
	cfg.ConnConfig.RuntimeParams["statement_timeout"] = "6000"
	cfg.ConnConfig.RuntimeParams["idle_in_transaction_session_timeout"] = "10000"
	return pgxpool.NewWithConfig(ctx, cfg)
}
