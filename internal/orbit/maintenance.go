package orbit

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"time"
)

func (s *server) syncBalance(ctx context.Context, id string) bool {
	p := s.Channels[id]
	ctx, stop := context.WithTimeout(ctx, 8*time.Second)
	defer stop()
	req, e := http.NewRequestWithContext(ctx, "GET", p.balanceURL, nil)
	if e != nil {
		return false
	}
	req.Header.Set("Authorization", "Bearer "+p.keys[0])
	resp, e := s.client.Do(req)
	if e == nil {
		defer resp.Body.Close()
		var data struct {
			Available *bool `json:"is_available"`
			Infos     []struct {
				Currency string
				Amount   json.Number `json:"total_balance"`
			} `json:"balance_infos"`
		}
		if resp.StatusCode == 200 && json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&data) == nil && data.Available != nil {
			for _, v := range data.Infos {
				if v.Currency == "CNY" && costRE.MatchString(v.Amount.String()) {
					_, e = s.pool.Exec(ctx, "UPDATE channels SET balance=$1,balanceat=$2,balanceerror=0,available=$3 WHERE id=$4", nano(v.Amount.String()), now(), flag(*data.Available), id)
					return e == nil
				}
			}
		}
	}
	s.pool.Exec(context.Background(), "UPDATE channels SET balanceerror=1 WHERE id=$1", id)
	return false
}
func (s *server) refresh(ctx context.Context) {
	for id, p := range s.Channels {
		if p.balanceURL == "" || ctx.Err() != nil {
			continue
		}
		var enabled int64
		if s.pool.QueryRow(ctx, "SELECT enabled FROM channels WHERE id=$1", id).Scan(&enabled) == nil && enabled == 1 {
			s.syncBalance(ctx, id)
		}
	}
}
func (s *server) maintenance(ctx context.Context) {
	sweep := time.NewTicker(time.Minute)
	defer sweep.Stop()
	sync := time.NewTicker(15 * time.Minute)
	defer sync.Stop()
	go s.refresh(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-sync.C:
			go s.refresh(ctx)
		case <-sweep.C:
			if _, e := s.pool.Exec(ctx, "UPDATE calls SET state='review' WHERE state='pending' AND ts<$1", now()-600000); e != nil {
				log.Print("账单巡检失败")
			}
			s.pool.Exec(ctx, "DELETE FROM sessions WHERE expires<$1", now())
			if s.Email != nil {
				s.pool.Exec(ctx, "DELETE FROM login_events WHERE ts<$1", now()-90*day)
				if s.Email.notices {
					s.lowBalanceMail(ctx)
				}
			}
		}
	}
}

// Scan outside the settlement path. Bound reminders per sweep and per account.
func (s *server) lowBalanceMail(ctx context.Context) {
	rows, err := s.pool.Query(ctx, `WITH due AS (
	 SELECT a.id FROM accounts a LEFT JOIN (SELECT uid,sum(hold) held FROM calls WHERE hold>0 GROUP BY uid) h ON h.uid=a.id
	 WHERE a.active=1 AND a.email IS NOT NULL AND a.low>0 AND a.balance-coalesce(h.held,0)<=a.low
	 AND coalesce(a.low_notice_at,0)<$1 ORDER BY a.low_notice_at NULLS FIRST LIMIT 20
	) UPDATE accounts a SET low_notice_at=$2 FROM due WHERE a.id=due.id RETURNING a.email`, now()-day, now())
	if err != nil {
		log.Print("余额提醒查询失败")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var to string
		if rows.Scan(&to) == nil {
			s.Email.notify(to, "账户可用余额已达到提醒线，请登录控制台核对用量及余额。")
		}
	}
}
