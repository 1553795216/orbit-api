package orbit

import (
	"encoding/json"
	"testing"
	"time"
)

func TestBilling(t *testing.T) {
	var rate Prices
	if err := json.Unmarshal([]byte("[0.001,2,3]"), &rate); err != nil {
		t.Fatal(err)
	}
	if got := rate.Discount(50).Fee(Usage{10, 2, 3}); got != 12502 {
		t.Fatal(got)
	}
	for _, raw := range []string{"[0,0,3]", "[0,1]", "[0,1,2,3]", "[2,1,1]", "[0,0.0001,2]", "[0,1001,2]"} {
		if json.Unmarshal([]byte(raw), &rate) == nil {
			t.Error(raw)
		}
	}
}
func TestCacheCounters(t *testing.T) {
	for _, raw := range []string{
		`{"prompt_tokens":5,"completion_tokens":1,"prompt_cache_miss_tokens":2}`,
		`{"prompt_tokens":5,"completion_tokens":1,"prompt_tokens_details":{"cached_tokens":3}}`,
	} {
		u, ok := parseUsage([]byte(raw))
		if !ok || u != (Usage{5, 3, 1}) {
			t.Error(raw)
		}
	}
	for _, raw := range []string{`{}`, `{"prompt_tokens":5,"completion_tokens":1}`, `{"prompt_tokens":5,"completion_tokens":1,"prompt_cache_hit_tokens":2,"prompt_cache_miss_tokens":1}`} {
		if _, ok := parseUsage([]byte(raw)); ok {
			t.Error(raw)
		}
	}
}
func TestPeak(t *testing.T) {
	mon := time.Date(2026, 1, 5, 1, 0, 0, 0, time.UTC)
	if !peak(mon, nil) || peak(mon, []string{"2026-01-05"}) || peak(mon.Add(3*time.Hour), nil) || peak(mon.Add(-24*time.Hour), nil) {
		t.Fail()
	}
}

func TestSnapshotCanReadHistoricalChannelFactor(t *testing.T) {
	// A valid 500% channel adjustment can exceed the ceiling for base tariffs.
	var rate Rate
	if err := json.Unmarshal([]byte(`{"price":[1,2,3],"cost":[1.01,4000,5000]}`), &rate); err != nil {
		t.Fatal(err)
	}
	if rate.Cost.Fee(Usage{2, 1, 1}) != 9001010 {
		t.Fatal(rate)
	}
	if (Schedule{Peak: rate, Off: rate}).valid() {
		t.Error("accepted adjusted cost as a base tariff")
	}
}
