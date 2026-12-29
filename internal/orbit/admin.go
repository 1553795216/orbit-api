package orbit

import (
	"encoding/json"
	"regexp"
)

func operations(d db, b Object) Object {
	days := int64(7)
	if b["days"] != nil {
		days = integer(b["days"], 1, 30)
	}
	require(days == 1 || days == 7 || days == 30, 400, "请选择今天、近 7 天或近 30 天")
	group := str(b["group"])
	if group == "" {
		group = "channel"
	}
	field := map[string]string{"channel": "coalesce(c.channel,'未归属')", "customer": "a.name", "model": "c.model"}[group]
	require(field != "", 400, "分组无效")
	since := midnight(now()) - (days-1)*day
	report := d.one(`SELECT coalesce(sum(amount) FILTER(WHERE amount>0),0) receipts,-coalesce(sum(amount) FILTER(WHERE amount<0),0) refunds FROM credits WHERE ts>=$1`, since)
	report["rows"] = d.all(`SELECT `+field+` AS item,count(*) n,sum(c.bill) bill,sum(c.cost) estimate,sum(coalesce(c.actual,c.cost)) cost,count(c.actual) matched,
 count(*) FILTER(WHERE c.bill<coalesce(c.actual,c.cost)) losses FROM calls c JOIN accounts a ON a.id=c.uid
 WHERE c.ts>=$1 AND c.state IN ('ok','resolved') GROUP BY item ORDER BY bill DESC`, since)
	report["open"] = d.count("SELECT count(*) FROM calls WHERE ts>=$1 AND state IN ('review','pending')", since)
	overrides := []string{}
	for _, row := range d.all("SELECT model FROM pricing ORDER BY model") {
		overrides = append(overrides, row["model"].(string))
	}
	return Object{"report": report, "overrides": overrides, "audit": d.all(`SELECT t.ts,t.action,t.target,t.actor,a.name FROM audit t LEFT JOIN accounts a ON a.id=t.actor ORDER BY t.rowid DESC LIMIT 100`)}
}
func (s *server) summary(d db, t int64, super bool) Object {
	rows := d.all(`WITH recent AS (SELECT channel,count(*) n,count(*) FILTER(WHERE result='ok') ok,round(avg(ms)) latency FROM attempts WHERE ts>=$2 GROUP BY channel),
 spend AS (SELECT channel,sum(coalesce(actual,cost)+costhold)::bigint used FROM calls WHERE ts>=$3 GROUP BY channel)
 SELECT c.id,c.name,c.enabled,c.priority,c.factor,c.budget,c.low,c.failures,c.cooldown,c.laststatus "lastStatus",c.lastat "lastAt",
 c.balance,c.balanceat "balanceAt",c.balanceerror "balanceError",c.available,coalesce(spend.used,0) used,
 json_build_object('n',coalesce(r.n,0),'ok',coalesce(r.ok,0),'latency',r.latency) recent,
 coalesce(x.weight,1) weight,coalesce(x.groups,'{}') groups,coalesce(x.mapping,'{}') mapping
 FROM channels c LEFT JOIN recent r ON c.id=r.channel LEFT JOIN spend ON spend.channel=c.id
 LEFT JOIN route_rules x ON x.channel=c.id WHERE c.id=ANY($1) ORDER BY c.priority,c.id`, s.IDs, t-day, midnight(t))
	alerts, ready := 0, false
	for i, v := range rows {
		p := s.Channels[v["id"].(string)]
		v["canSync"] = p.balanceURL != ""
		v["keyCount"] = len(p.keys)
		paused := v["cooldown"].(int64) > t
		over := v["budget"].(int64) > 0 && v["used"].(int64) >= v["budget"].(int64)
		warn := v["low"].(int64) > 0 && v["balance"] != nil && v["balance"].(int64) <= v["low"].(int64)
		stale := v["balanceAt"] != nil && t-v["balanceAt"].(int64) > 1800000
		v["paused"], v["over"], v["warning"], v["stale"] = paused, over, warn, stale
		if !super {
			// Construct a public subset so future upstream fields stay private.
			visible := Object{}
			for _, key := range []string{"id", "name", "enabled", "priority", "paused", "over", "cooldown", "recent", "lastAt", "lastStatus", "groups", "mapping", "keyCount", "weight"} {
				visible[key] = v[key]
			}
			rows[i] = visible
		}
		if v["enabled"] == int64(1) {
			if !paused && !over {
				ready = true
			}
			if paused || over || super && (warn || stale || v["balanceError"] != int64(0) || v["available"] == int64(0)) {
				alerts++
			}
		}
	}
	result := Object{"list": rows, "alerts": alerts, "ready": ready,
		"capacity": Object{"max": s.Max, "active": s.active.Load(), "waiting": s.waiting.Load()}}
	if super {
		result["loss"] = d.count("SELECT count(*) FROM calls WHERE ts>=$1 AND bill<coalesce(actual,cost) AND state IN ('ok','resolved')", midnight(t))
	}
	return result
}

var targetModel = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/:-]{0,127}$`)

func stringsList(v any) []string {
	values, ok := v.([]any)
	require(ok && len(values) <= 150, 400, "请提供列表")
	out := []string{}
	for _, entry := range values {
		out = append(out, label(entry, 64))
	}
	return out
}
func (s *server) configure(d db, me identity, action string, b Object) Object {
	actor := me.uid
	channel := str(b["id"])
	switch action {
	case "channel":
		require(s.Channels[channel].ID != "", 400, "未知渠道")
		name := label(b["name"], 40)
		if !me.super {
			for _, key := range []string{"factor", "budget", "low"} {
				_, found := b[key]
				require(!found, 403, "仅限超级管理员修改采购设置")
			}
			d.exec(`UPDATE channels SET name=$1,enabled=$2,priority=$3,
			cooldown=CASE WHEN $4 THEN 0 ELSE cooldown END, failures=CASE WHEN $4 THEN 0 ELSE failures END WHERE id=$5`,
				name, flag(b["enabled"]), integer(b["priority"], 1, 999), b["resume"] == true, channel)
			d.audit(actor, action, channel+" · "+name)
			break
		}
		d.exec(`UPDATE channels SET name=$1,enabled=$2,priority=$3,factor=$4,budget=$5,low=$6,
   cooldown=CASE WHEN $7 THEN 0 ELSE cooldown END, failures=CASE WHEN $7 THEN 0 ELSE failures END WHERE id=$8`,
			name, flag(b["enabled"]), integer(b["priority"], 1, 999), integer(b["factor"], 1, 500), optional(b["budget"]), optional(b["low"]), b["resume"] == true, channel)
		d.audit(actor, action, channel+" · "+name+" · "+str(b["factor"])+"%")
	case "pricing":
		model := str(b["model"])
		_, found := s.Models[model]
		require(found, 400, "模型不存在")
		// Serialize inserts as well as edits so a sales-only update can never
		// restore a stale procurement rate over a concurrent owner update.
		d.exec("SELECT pg_advisory_xact_lock(815,hashtext($1))", model)
		if b["reset"] == true {
			require(me.super, 403, "仅限超级管理员恢复文件价")
			d.exec("DELETE FROM pricing WHERE model=$1", model)
			d.audit(actor, "reset price", model)
		} else {
			var schedule Schedule
			if me.super {
				require(json.Unmarshal([]byte(asJSON(b["rates"])), &schedule) == nil, 400, "费率无效")
			} else {
				schedule = s.Models[model]
				if row := d.one("SELECT rates FROM pricing WHERE model=$1", model); row != nil {
					schedule = readSchedule(str(row["rates"]))
				}
				for period, price := range map[string]*Prices{"peak": &schedule.Peak.Price, "off": &schedule.Off.Price} {
					rate := object(object(b["rates"])[period])
					_, cost := rate["cost"]
					require(!cost, 403, "仅限超级管理员修改采购成本")
					require(json.Unmarshal([]byte(asJSON(rate["price"])), price) == nil, 400, "费率无效")
				}
			}
			require(schedule.valid(), 400, "费率无效")
			d.exec("INSERT INTO pricing(model,rates) VALUES($1,$2) ON CONFLICT(model) DO UPDATE SET rates=excluded.rates", model, asJSON(schedule))
			d.audit(actor, action, model+" · "+asJSON(schedule))
		}
	case "costs":
		rows, _ := b["rows"].([]any)
		require(len(rows) > 0 && len(rows) <= 40, 400, "一次可核对 1 至 40 笔")
		for _, value := range rows {
			row := object(value)
			rid, ref := label(row["id"], 40), label(row["ref"], 80)
			require(d.exec("UPDATE calls SET actual=$1,costref=$2 WHERE id=$3 AND actual IS NULL AND state IN ('ok','resolved')", actual(row["amount"]), ref, rid) == 1, 409, "账单不可核对，整批未入账")
			d.audit(actor, "cost", rid+" · "+ref+" · ¥"+str(row["amount"]))
		}
	case "group":
		name := label(b["name"], 40)
		models := stringsList(b["models"])
		for _, model := range models {
			_, ok := s.Models[model]
			require(ok, 400, "模型不存在")
		}
		d.exec(`INSERT INTO customer_groups(name,discount,rpm,concurrency,models) VALUES($1,$2,$3,$4,$5)
  ON CONFLICT(name) DO UPDATE SET discount=excluded.discount,rpm=excluded.rpm,concurrency=excluded.concurrency,models=excluded.models`,
			name, integer(b["discount"], 1, 100), integer(b["rpm"], 1, 1000000), integer(b["concurrency"], 1, s.Max), models)
		d.audit(actor, action, name)
	case "membership":
		uid := id(b["uid"])
		require(d.one("SELECT id FROM accounts WHERE id=$1 AND admin=0 FOR UPDATE", uid) != nil, 400, "客户不存在")
		group, ok := b["group"].(string)
		require(ok, 400, "请指定分组")
		if group == "" {
			d.exec("DELETE FROM memberships WHERE uid=$1", uid)
		} else {
			require(d.one("SELECT name FROM customer_groups WHERE name=$1", group) != nil, 400, "分组不存在")
			d.exec("INSERT INTO memberships(uid,group_name) VALUES($1,$2) ON CONFLICT(uid) DO UPDATE SET group_name=excluded.group_name", uid, group)
		}
		d.audit(actor, action, str(uid)+" · "+group)
	case "route":
		require(s.Channels[channel].ID != "", 400, "未知渠道")
		groups := stringsList(b["groups"])
		require(d.count("SELECT count(*) FROM customer_groups WHERE name=ANY($1)", groups) == int64(len(groups)), 400, "分组不存在或重复")
		mapping := object(b["mapping"])
		require(mapping != nil, 400, "请提供模型映射")
		for k, v := range mapping {
			_, ok := s.Models[k]
			target, valid := v.(string)
			require(ok && valid && targetModel.MatchString(target), 400, "模型映射无效")
		}
		d.exec(`INSERT INTO route_rules(channel,weight,groups,mapping) VALUES($1,$2,$3,$4)
   ON CONFLICT(channel) DO UPDATE SET weight=excluded.weight,groups=excluded.groups,mapping=excluded.mapping`,
			channel, integer(b["weight"], 1, 10000), groups, asJSON(mapping))
		d.audit(actor, action, channel+" · "+asJSON(mapping))
	default:
		panic(problem{404, "未知操作"})
	}
	return Object{"ok": true}
}
