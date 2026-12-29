package orbit

import (
	"context"
	"encoding/json"
	"math/rand/v2"
	"time"
)

type reservation struct {
	ID, Model, Group, Channel, Target string
	TS                                int64
	Worst                             Usage
	Rate                              Rate
	Tried                             []string
}
type attempt struct {
	channel       string
	start, status int64
}

func (a attempt) record(d db, id, result string) {
	if a.channel == "" {
		return
	}
	t := now()
	pause := int64(0)
	switch a.status {
	case 401, 402, 403:
		pause = 300000
	case 429:
		pause = 30000
	}
	d.exec(`INSERT INTO attempts(request,channel,ts,ms,status,result) VALUES($1,$2,$3,$4,$5,$6)`, id, a.channel, a.start, t-a.start, a.status, result)
	d.exec(`UPDATE channels SET failures=CASE WHEN $1 THEN failures+1 ELSE 0 END,
 cooldown=greatest(cooldown,CASE WHEN $2::bigint>0 THEN $3::bigint+$2
 WHEN $1 AND failures>=2 THEN $3::bigint+60000 ELSE 0 END),laststatus=$4,lastat=$3
 WHERE id=$5`, result == "unknown" || pause > 0, pause, t, a.status, a.channel)
}

// Lock the customer before reading holds. A new READ COMMITTED snapshot includes any
// reservation that just released this lock. No SQL connection survives the network call.
func (s *server) reserve(ctx context.Context, digest, model string, worst Usage) *reservation {
	r := &reservation{ID: "lc_" + secret()[:22], Model: model, Worst: worst, Tried: []string{}}
	s.tx(ctx, func(d db) {
		owner := d.one(`SELECT a.id FROM accounts a JOIN keys k ON k.uid=a.id
    WHERE k.digest=$1 AND a.active=1 AND k.active=1 FOR UPDATE OF a`, digest)
		require(owner != nil, 401, "无效或已停用的 API Key")
		t := now()
		r.TS = t
		k := d.one(`SELECT k.id,k.uid,k.rpm,k.cap,k.spent,coalesce(k.model,'') model,
   a.balance,a.dailycap,least(a.discount,coalesce(g.discount,100)) discount,
   coalesce(g.name,'') groupname,coalesce(g.rpm,$5::bigint) allowed,coalesce(g.concurrency,$6::bigint) slots,
   (g.name IS NULL OR cardinality(g.models)=0 OR $4=ANY(g.models)) permitted,p.rates,
   (SELECT count(*) FROM calls WHERE uid=k.uid AND ts>=$2) recent,
   (SELECT count(*) FROM calls WHERE kid=k.id AND ts>=$2 AND k.rpm>0) keyrecent,
   (SELECT coalesce(sum(bill+hold),0)::bigint FROM calls WHERE uid=k.uid AND ts>=$3 AND a.dailycap>0) today,
   h.* FROM keys k JOIN accounts a ON a.id=k.uid LEFT JOIN pricing p ON p.model=$4
   LEFT JOIN memberships m ON m.uid=a.id LEFT JOIN customer_groups g ON g.name=m.group_name
   CROSS JOIN LATERAL (SELECT coalesce(sum(hold),0)::bigint total,coalesce(sum(hold) FILTER(WHERE kid=k.id),0)::bigint own,
   count(*) FILTER(WHERE state='pending') busy FROM calls WHERE uid=k.uid AND hold>0) h
   WHERE k.digest=$1 AND k.active=1 AND a.active=1 AND (k.expires=0 OR k.expires>$7)`, digest, t-60000, midnight(t), model, s.RPM, s.Concurrency, t)
		require(k != nil, 401, "无效、过期或已停用的 API Key")
		require(k["permitted"] == true && (k["model"] == "" || k["model"] == model), 403, "该密钥无此模型权限")
		require(k["recent"].(int64) < k["allowed"].(int64) && k["busy"].(int64) < k["slots"].(int64), 429, "请求过于频繁")
		require(k["rpm"] == int64(0) || k["keyrecent"].(int64) < k["rpm"].(int64), 429, "密钥已达到每分钟请求上限")
		schedule := s.Models[model]
		if k["rates"] != nil {
			schedule = readSchedule(k["rates"].(string))
		}
		r.Rate = schedule.Off
		if peak(time.UnixMilli(t), s.Holidays) {
			r.Rate = schedule.Peak
		}
		r.Rate.Price = r.Rate.Price.Discount(k["discount"].(int64))
		r.Group = k["groupname"].(string)
		hold := r.Rate.Price.Fee(worst)
		require(k["balance"].(int64)-k["total"].(int64) >= hold && k["cap"].(int64)-k["spent"].(int64)-k["own"].(int64) >= hold, 402, "余额或密钥额度不足，可尝试降低 max_tokens")
		require(k["dailycap"] == int64(0) || k["today"].(int64)+hold <= k["dailycap"].(int64), 402, "本次预占会超过今日消费上限")
		snapshot, ok := s.choose(d, r)
		require(ok, 503, "暂无可用渠道或渠道预算不足，请稍后重试")
		d.exec(`INSERT INTO calls(id,uid,kid,model,ts,state,hold,rates,channel,costhold)
   VALUES($1,$2,$3,$4,$5,'pending',$6,$7,$8,$9)`, r.ID, k["uid"], k["id"], model, t, hold, asJSON(snapshot), r.Channel, snapshot.Cost.Fee(worst))
	})
	return r
}
func readSchedule(data string) Schedule {
	var schedule Schedule
	require(json.Unmarshal([]byte(data), &schedule) == nil && schedule.valid(), 503, "模型费率配置异常")
	return schedule
}

// Empty mapping means all models. A non-empty mapping is an allow-list.
// Preserve v1 numeric priority (lowest first). Weight only applies within one tier.
func (s *server) choose(d db, r *reservation) (Rate, bool) {
	rows := d.all(`SELECT c.id,c.priority,c.factor,c.budget,coalesce(x.weight,1) weight,
 coalesce(x.mapping->>$4,$4) target
 FROM channels c LEFT JOIN route_rules x ON x.channel=c.id
 WHERE c.id=ANY($1) AND NOT(c.id=ANY($2)) AND c.enabled=1 AND c.cooldown<=$3
 AND (x.mapping IS NULL OR x.mapping='{}' OR x.mapping ? $4)
 AND (x.groups IS NULL OR cardinality(x.groups)=0 OR $5=ANY(x.groups))
 ORDER BY c.priority,c.id`, s.IDs, r.Tried, now(), r.Model, r.Group)
	var sum, priority int64
	snapshot := r.Rate
	for _, c := range rows {
		if sum > 0 && priority != c["priority"].(int64) {
			break
		}
		id := c["id"].(string)
		cost := r.Rate.Cost.Discount(c["factor"].(int64))
		// Compare all three token classes after both discounts, before placing a hold.
		if !s.AllowBelowCost && (cost[0] > r.Rate.Price[0] || cost[1] > r.Rate.Price[1] || cost[2] > r.Rate.Price[2]) {
			continue
		}
		if budget := c["budget"].(int64); budget > 0 {
			d.exec("SELECT pg_advisory_xact_lock(813,hashtext($1))", id)
			start := midnight(r.TS)
			used := d.count(`SELECT coalesce(sum(coalesce(actual,cost)+costhold),0)::bigint FROM calls WHERE channel=$1 AND ts>=$2 AND ts<$3`, id, start, start+day)
			if used+cost.Fee(r.Worst) > budget {
				continue
			}
		}
		weight := c["weight"].(int64)
		sum += weight
		if rand.Int64N(sum) < weight {
			priority = c["priority"].(int64)
			r.Channel = id
			r.Target = c["target"].(string)
			snapshot.Cost = cost
		}
	}
	return snapshot, sum > 0
}
func (s *server) handoff(ctx context.Context, r *reservation, a attempt) bool {
	r.Tried = append(r.Tried, r.Channel)
	var ok bool
	s.tx(ctx, func(d db) {
		var v Rate
		v, ok = s.choose(d, r)
		if !ok {
			return
		}
		n := d.exec("UPDATE calls SET channel=$2,costhold=$3,rates=$4 WHERE id=$1 AND state='pending'", r.ID, r.Channel, v.Cost.Fee(r.Worst), asJSON(v))
		require(n == 1, 409, "账单已处理")
		a.record(d, r.ID, "rejected")
	})
	return ok
}

// Both automated and manual reconciliation consume the original immutable price snapshot.
func settle(d db, id, state string, u Usage, upstream string, a attempt, actor int64, ref string) bool {
	from := "pending"
	if actor != 0 {
		from = "review"
	}
	row := d.one(`SELECT uid,kid,ts,hold,costhold,rates FROM calls WHERE id=$1 AND state=$2 FOR UPDATE`, id, from)
	require(row != nil, 409, "账单已处理或不存在")
	var rate Rate
	must(json.Unmarshal([]byte(row["rates"].(string)), &rate))
	require(rate.Price.valid() && rate.Cost.valid() && u.valid(), 409, "账单数据异常")
	bill, cost := rate.Price.Fee(u), rate.Cost.Fee(u)
	if actor != 0 {
		require(bill <= row["hold"].(int64), 400, "账单超过预占上限")
	} else if bill > row["hold"].(int64) || cost > row["costhold"].(int64) {
		state = "review"
	}
	ms := now() - row["ts"].(int64)
	if state == "review" {
		d.exec("UPDATE calls SET state='review',ms=$2,upstream=coalesce(nullif($3,''),upstream) WHERE id=$1", id, ms, upstream)
		a.record(d, id, "unknown")
		return false
	}
	if bill > 0 {
		require(d.exec("UPDATE accounts SET balance=balance-$1 WHERE id=$2 AND balance>=$1", bill, row["uid"]) == 1, 409, "账户余额异常")
		d.exec("UPDATE keys SET spent=spent+$1 WHERE id=$2", bill, row["kid"])
	}
	d.exec(`UPDATE calls SET state=$2,hold=0,costhold=0,input=$3,hit=$4,output=$5,bill=$6,cost=$7,
 ms=CASE WHEN state='review' THEN ms ELSE $8 END,upstream=coalesce(nullif($9,''),upstream),ref=nullif($10,'') WHERE id=$1`,
		id, state, u.Input, u.Hit, u.Output, bill, cost, ms, upstream, ref)
	if actor != 0 {
		d.audit(actor, "settle", id)
	}
	result := "ok"
	if state == "failed" {
		result = "rejected"
	}
	a.record(d, id, result)
	return true
}
