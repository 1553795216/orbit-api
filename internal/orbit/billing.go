package orbit

import (
	"encoding/json"
	"errors"
	"math"
	"slices"
	"time"
)

const day int64 = 86400000

var china = time.FixedZone("UTC+8", 8*3600)

func now() int64              { return time.Now().UnixMilli() }
func date(ms int64) string    { return time.UnixMilli(ms).In(china).Format(time.DateOnly) }
func midnight(ms int64) int64 { return ms - (ms+8*3600000)%day }
func peak(at time.Time, holidays []string) bool {
	local := at.In(china)
	h := local.Hour()
	return local.Weekday() != time.Sunday && local.Weekday() != time.Saturday &&
		!slices.Contains(holidays, local.Format(time.DateOnly)) && (h >= 9 && h < 12 || h >= 14 && h < 18)
}

// Prices stores integer nano-yuan per token. Only the wire format uses CNY per million.
type Prices [3]int64
type Rate struct {
	Price Prices `json:"price"`
	Cost  Prices `json:"cost"`
}
type Schedule struct {
	Peak Rate `json:"peak"`
	Off  Rate `json:"off"`
}

func (p Prices) valid() bool { return p[0] >= 0 && p[0] <= p[1] && p[1] > 0 && p[2] > 0 }
func (s Schedule) valid() bool {
	for _, p := range []Prices{s.Peak.Price, s.Off.Price, s.Peak.Cost, s.Off.Cost} {
		if !p.valid() || slices.Max(p[:]) > 1_000_000 {
			return false
		}
	}
	return true
}
func (p *Prices) UnmarshalJSON(data []byte) error {
	return p.parse(data, 1000)
}

// Historical calls store the post-multiplier cost. Only schedules are capped at the base rate.
func (r *Rate) UnmarshalJSON(data []byte) error {
	var raw struct {
		Price Prices
		Cost  json.RawMessage
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	r.Price = raw.Price
	return r.Cost.parse(raw.Cost, 5000)
}
func (p *Prices) parse(data []byte, maxPrice float64) error {
	var a []*float64
	invalid := errors.New("费率无效")
	if json.Unmarshal(data, &a) != nil || len(a) != 3 {
		return invalid
	}
	for i, n := range a {
		if n == nil || *n < 0 || *n > maxPrice || math.Round(*n*1000)/1000 != *n {
			return invalid
		}
		p[i] = int64(math.Round(*n * 1000))
	}
	if !p.valid() {
		return invalid
	}
	return nil
}
func (p Prices) MarshalJSON() ([]byte, error) {
	return json.Marshal([3]float64{float64(p[0]) / 1000, float64(p[1]) / 1000, float64(p[2]) / 1000})
}
func (p Prices) Discount(percent int64) Prices {
	for i, v := range p {
		if v > 0 {
			p[i] = max(1, (v*percent+50)/100)
		}
	}
	return p
}

type Usage struct{ Input, Hit, Output int64 }

func (u Usage) valid() bool {
	return u.Hit >= 0 && u.Hit <= u.Input && u.Input <= 2000000 && u.Output >= 0 && u.Output <= 2000000
}
func (p Prices) Fee(u Usage) int64 { return p[0]*u.Hit + p[1]*(u.Input-u.Hit) + p[2]*u.Output }
func parseUsage(data []byte) (Usage, bool) {
	var v struct {
		Input   *int64 `json:"prompt_tokens"`
		Output  *int64 `json:"completion_tokens"`
		Hit     *int64 `json:"prompt_cache_hit_tokens"`
		Miss    *int64 `json:"prompt_cache_miss_tokens"`
		Details struct {
			Cached *int64 `json:"cached_tokens"`
		} `json:"prompt_tokens_details"`
	}
	if json.Unmarshal(data, &v) != nil || v.Input == nil || v.Output == nil {
		return Usage{}, false
	}
	u := Usage{Input: *v.Input, Output: *v.Output}
	switch {
	case v.Hit != nil:
		u.Hit = *v.Hit
	case v.Details.Cached != nil:
		u.Hit = *v.Details.Cached
	case v.Miss != nil:
		u.Hit = u.Input - *v.Miss
	default:
		return Usage{}, false
	}
	return u, u.valid() && (v.Miss == nil || *v.Miss == u.Input-u.Hit)
}
