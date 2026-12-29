package orbit

import (
	"bytes"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"
)

func (s *server) orderedModels(values Object) json.RawMessage {
	var data bytes.Buffer
	data.WriteByte('{')
	for _, id := range s.ModelOrder {
		v, ok := values[id]
		if !ok {
			continue
		}
		if data.Len() > 1 {
			data.WriteByte(',')
		}
		data.WriteString(asJSON(id))
		data.WriteByte(':')
		data.WriteString(asJSON(v))
	}
	data.WriteByte('}')
	return data.Bytes()
}

func (s *server) prices(d db, me identity) (Object, Object, Object, []string) {
	models := maps.Clone(s.Models)
	overrides := []string{}
	for _, row := range d.all("SELECT model,rates FROM pricing ORDER BY model") {
		id := row["model"].(string)
		if _, ok := models[id]; ok {
			models[id] = readSchedule(row["rates"].(string))
			overrides = append(overrides, id)
		}
	}
	public, personal, console := Object{}, Object{}, Object{}
	for id, v := range models {
		public[id] = Object{"off": v.Off.Price, "peak": v.Peak.Price}
		if me.admin {
			if me.super {
				console[id] = v
			} else {
				console[id] = Object{"off": Object{"price": v.Off.Price}, "peak": Object{"price": v.Peak.Price}}
			}
			continue
		}
		if len(me.models) > 0 && !slices.Contains(me.models, id) {
			continue
		}
		off, peak := v.Off.Price.Discount(me.discount), v.Peak.Price.Discount(me.discount)
		personal[id] = Object{"off": off, "peak": peak}
		console[id] = Object{"off": Object{"price": off}, "peak": Object{"price": peak}}
	}
	return public, personal, console, overrides
}
func (s *server) catalog(d db, me identity) Object {
	pub, personal, _, _ := s.prices(d, me)
	period := "off"
	if peak(time.Now(), s.Holidays) {
		period = "peak"
	}
	out := Object{"siteName": s.platformName(), "registration": d.one("SELECT registration FROM identity_policy")["registration"], "models": s.orderedModels(pub), "period": period, "rpm": me.rpm, "concurrency": me.concurrency, "reference": s.Reference, "support": nil, "role": nil}
	if s.Email != nil {
		out["emailAuth"] = true
	}
	if s.Support != "" {
		out["support"] = s.Support
	}
	if me.admin {
		out["role"] = "admin"
	} else if me.uid != 0 {
		out["role"] = "console"
		out["personal"] = s.orderedModels(personal)
	}
	return out
}
func (s *server) status(d db) Object {
	s.statusMu.Lock()
	defer s.statusMu.Unlock()
	at := now()
	if s.snapshot != nil && at-s.snapshot["at"].(int64) < 15000 {
		return s.snapshot
	}
	rows := d.all(`SELECT model,(ts-$1)/3600000 slot,count(*) total,count(*) FILTER(WHERE state='ok') good,
 coalesce(sum(ms) FILTER(WHERE state='ok'),0)::bigint elapsed FROM calls
 WHERE ts>=$1 AND ts<$2 AND state<>'pending' GROUP BY model,slot`, at-day, at)
	models := Object{}
	for model := range s.Models {
		hours := make([]any, 24)
		var total, good, elapsed int64
		for _, r := range rows {
			if r["model"] != model {
				continue
			}
			n, g := r["total"].(int64), r["good"].(int64)
			total += n
			good += g
			elapsed += r["elapsed"].(int64)
			state := "mixed"
			if g == 0 {
				state = "failed"
			} else if g == n {
				state = "ok"
			}
			hours[r["slot"].(int64)] = state
		}
		m := Object{"hours": hours, "success": nil, "latency": nil}
		if total > 0 {
			m["success"] = float64(good*10000/total) / 100
		}
		if good > 0 {
			m["latency"] = (elapsed + good/2) / good
		}
		models[model] = m
	}
	ready := d.one(`SELECT id FROM channels c WHERE id=ANY($1) AND enabled=1 AND cooldown<=$2 AND
 (budget=0 OR budget>(SELECT coalesce(sum(coalesce(actual,cost)+costhold),0) FROM calls WHERE channel=c.id AND ts>=$3)) LIMIT 1`, s.IDs, at, midnight(at)) != nil
	s.snapshot = Object{"at": at, "models": s.orderedModels(models), "available": ready}
	return s.snapshot
}

func (s *server) state(d db, m identity) Object {
	t := now()
	uid := m.uid
	costs := ""
	if m.admin {
		uid = 0
	}
	if m.super {
		costs = ",sum(coalesce(actual,cost)) cost"
	}
	accounts := d.all(`SELECT a.id,a.name,a.email,a.totp_secret IS NOT NULL mfa,a.balance,a.active,a.self,a.discount,a.dailycap "dailyCap",a.low,a.pass IS NOT NULL activated,
 coalesce(t.used,0) "todayUsed",coalesce(h.held,0) held,m.group_name "group"
 FROM accounts a LEFT JOIN memberships m ON m.uid=a.id
 LEFT JOIN (SELECT uid,sum(bill+hold) used FROM calls WHERE ts>=$2 AND ($1::bigint=0 OR uid=$1) GROUP BY uid) t ON t.uid=a.id
 LEFT JOIN (SELECT uid,sum(hold) held FROM calls WHERE hold>0 AND ($1=0 OR uid=$1) GROUP BY uid) h ON h.uid=a.id
 WHERE a.admin=0 AND ($1=0 OR a.id=$1) ORDER BY a.id DESC`, uid, midnight(t))
	keys := d.all(`SELECT k.id,k.uid,k.name,k.mask,k.cap,k.spent,k.active,k.created,k.model,k.rpm,k.expires,coalesce(h.held,0) held
 FROM keys k LEFT JOIN (SELECT kid,sum(hold) held FROM calls WHERE hold>0 AND ($1::bigint=0 OR uid=$1) GROUP BY kid) h ON h.kid=k.id
 WHERE ($1=0 OR k.uid=$1) ORDER BY k.id DESC`, uid)
	daily := d.all(`SELECT to_char(to_timestamp(ts/1000) AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') d,model,count(*) n,
 sum(input+output) tokens,sum(bill) bill,count(*) FILTER(WHERE state='review') review`+costs+`
 FROM calls WHERE ($1::bigint=0 OR uid=$1) AND ts>=$2 GROUP BY d,model ORDER BY d`, uid, t-31*day)
	_, _, models, overrides := s.prices(d, m)
	v := Object{"siteName": s.platformName(), "me": Object{"id": m.uid, "name": m.name, "admin": m.admin, "role": m.role}, "now": t, "today": date(t), "rpm": m.rpm, "concurrency": m.concurrency, "peak": peak(time.UnixMilli(t), s.Holidays),
		"accounts": accounts, "keys": keys, "models": s.orderedModels(models), "daily": daily, "applications": []Object{}, "vouchers": []Object{},
		"credits": []Object{}, "deposits": []Object{},
		"review": d.count("SELECT count(*) FROM calls WHERE state='review' AND ($1::bigint=0 OR uid=$1)", uid)}
	if !m.admin || m.super {
		v["credits"] = d.all("SELECT ref,ts,uid,amount,actor FROM credits WHERE ($1::bigint=0 OR uid=$1) ORDER BY ts DESC LIMIT 100", uid)
		v["deposits"] = d.all("SELECT id,ts,uid,amount,ref,state,updated FROM deposits WHERE ($1::bigint=0 OR uid=$1) ORDER BY (state='open') DESC,ts DESC LIMIT 100", uid)
	}
	if m.admin {
		v["overrides"] = overrides
		v["applications"] = d.all("SELECT id,name,email,purpose,ts FROM applications ORDER BY ts")
		if m.super {
			v["vouchers"] = d.all(`SELECT id,tail,ref,uid,amount,created,expires,CASE WHEN state='open' AND expires<=$1 THEN 'expired' ELSE state END status,updated
   FROM vouchers ORDER BY (state='open' AND expires>$1) DESC,id DESC LIMIT 100`, t)
		}
		v["ops"] = s.summary(d, t, m.super)
		v["groups"] = d.all("SELECT name,discount,rpm,concurrency,models FROM customer_groups ORDER BY name")
	} else if len(accounts) > 0 {
		accounts[0]["discount"] = m.discount
	}
	return v
}

func history(d db, m identity, b Object) Object {
	where := []string{"true"}
	args := []any{}
	add := func(expr string, v any) { args = append(args, v); where = append(where, expr+"$"+str(len(args))) }
	fields, stats := "", ""
	if m.admin {
		fields = ",upstream,channel"
		if m.super {
			fields += `,cost,ref,rates,actual,costref "costRef"`
			stats = ",sum(coalesce(actual,cost)) cost"
		}
		if str(b["channel"]) != "" {
			add("channel=", str(b["channel"]))
		}
		if b["unmatched"] == true || str(b["unmatched"]) == "1" {
			require(m.super, 403, "仅限超级管理员")
			where = append(where, "actual IS NULL AND state IN ('ok','resolved')")
		}
	} else {
		add("uid=", m.uid)
	}
	for _, k := range []string{"uid", "kid", "state", "model", "id"} {
		if str(b[k]) != "" {
			if k == "uid" || k == "kid" {
				add(k+"=", id(b[k]))
			} else {
				add(k+"=", str(b[k]))
			}
		}
	}
	for _, k := range []string{"from", "to"} {
		if str(b[k]) != "" {
			t, e := time.ParseInLocation(time.DateOnly, str(b[k]), china)
			require(e == nil, 400, "日期无效")
			if k == "from" {
				add("ts>=", t.UnixMilli())
			} else {
				add("ts<", t.UnixMilli()+day)
			}
		}
	}
	offset, limit := int64(0), 15
	if b["offset"] != nil {
		offset = integer(b["offset"], 0, 9007199254740991)
	}
	if b["export"] == true {
		limit = 5000
	}
	filter := " FROM calls WHERE " + strings.Join(where, " AND ")
	totals := d.one("SELECT count(*) n,sum(bill) bill,sum(input+output) tokens"+stats+filter, args...)
	rows := d.all("SELECT id,uid,kid,ts,model,state,hold,input,hit,output,bill,ms"+fields+filter+" ORDER BY ts DESC,id DESC LIMIT "+str(limit)+" OFFSET "+str(offset), args...)
	return Object{"rows": rows, "stats": totals}
}
