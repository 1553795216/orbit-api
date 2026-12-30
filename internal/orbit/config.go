package orbit

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type Object = map[string]any

func hash(s string) string { v := sha256.Sum256([]byte(s)); return hex.EncodeToString(v[:]) }
func secret() string {
	var v [32]byte
	rand.Read(v[:])
	return base64.RawURLEncoding.EncodeToString(v[:])
}
func env(k, d string) string {
	if s := os.Getenv(k); s != "" {
		return s
	}
	return d
}

type provider struct {
	ID, Name, URL, KeyEnv, BalancePath string
	KeyEnvs                            []string
	keys                               []string
	balanceURL                         string
}

// Preserve file order: the homepage features the first two entries from the catalog.
type modelFile struct {
	names  []string
	values map[string]Schedule
}

func (f *modelFile) UnmarshalJSON(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	start, e := dec.Token()
	if e != nil || start != json.Delim('{') {
		return errors.New("模型配置无效")
	}
	f.values = make(map[string]Schedule)
	for dec.More() {
		key, e := dec.Token()
		if e != nil {
			return e
		}
		id, ok := key.(string)
		if _, duplicate := f.values[id]; !ok || duplicate {
			return errors.New("模型名称重复或无效")
		}
		var v Schedule
		if err := dec.Decode(&v); err != nil {
			return err
		}
		f.names = append(f.names, id)
		f.values[id] = v
	}
	_, e = dec.Token()
	return e
}

type config struct {
	Email                                            *emailService
	ModelOrder                                       []string
	Models                                           map[string]Schedule
	Holidays                                         []string
	Origin, Host, Support, Scope                     string
	localPort                                        string
	Max, Concurrency, RPM, Queue, UpRPM, UpTPM, Pool int64
	Proxy, Replica, AllowBelowCost                   bool
	Channels                                         map[string]provider
	IDs                                              []string
	Reference                                        Object
	Vendors                                          map[string]string
}

var modelID = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]{0,63}$`)
var channelID = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,30}$`)
var keyEnv = regexp.MustCompile(`^(DEEPSEEK_API_KEY|ORBIT_KEY_[A-Z0-9_]+)$`)

const officialURL = "https://api.deepseek.com/chat/completions"

// The cookie policy comes only from startup configuration, never request headers.
func (c *config) setOrigin(local bool) error {
	u, err := url.Parse(c.Origin)
	if err != nil || u.Hostname() == "" || c.Origin != u.Scheme+"://"+u.Host {
		return errors.New("PUBLIC_ORIGIN 地址无效")
	}
	c.Host = u.Host
	c.localPort = ""
	if local {
		port, err := strconv.ParseUint(u.Port(), 10, 16)
		if u.Scheme != "http" || (u.Hostname() != "localhost" && u.Hostname() != "127.0.0.1") || err != nil || port == 0 {
			return errors.New("LOCAL_HTTP 仅限带端口的本机 HTTP 地址")
		}
		c.localPort = u.Port()
	} else if u.Scheme != "https" {
		return errors.New("PUBLIC_ORIGIN 应为 HTTPS 域名")
	}
	return nil
}

func readConfig() (config, error) {
	var c config
	invalid := errors.New("请检查 rates.json、渠道和上限配置")
	raw, e := os.ReadFile(env("RATES_FILE", "rates.json"))
	var file struct {
		Models   modelFile
		Holidays []string
	}
	if e != nil || json.Unmarshal(raw, &file) != nil || len(file.Models.values) == 0 || file.Holidays == nil {
		return c, invalid
	}
	c.Models, c.ModelOrder, c.Holidays = file.Models.values, file.Models.names, file.Holidays
	for m, v := range c.Models {
		if !modelID.MatchString(m) || !v.valid() {
			return c, invalid
		}
	}
	for _, d := range c.Holidays {
		if _, e := time.Parse(time.DateOnly, d); e != nil {
			return c, invalid
		}
	}
	c.Origin = os.Getenv("PUBLIC_ORIGIN")
	if e := c.setOrigin(os.Getenv("LOCAL_HTTP") == "1"); e != nil {
		return c, e
	}
	c.Support = os.Getenv("SUPPORT_URL")
	if c.Support != "" {
		s, e := url.Parse(c.Support)
		if e != nil || s.Scheme != "https" || s.Host != "work.weixin.qq.com" || s.User != nil || len(s.Path) < 2 {
			return c, errors.New("客服地址无效")
		}
	}
	c.Scope = "orbit:{" + hash(env("LIMIT_SCOPE", "default")) + "}:"
	c.AllowBelowCost = os.Getenv("ALLOW_BELOW_COST") == "1"
	c.Proxy = os.Getenv("TRUST_PROXY") == "1"
	c.Replica = os.Getenv("RELAY_ONLY") == "1"
	var upstreamConcurrency int64
	values := []struct {
		name, def string
		dst       *int64
		low, high int64
	}{
		{"MAX_CONCURRENCY", "1000", &c.Max, 1, 10000}, {"UPSTREAM_CONCURRENCY", "0", &upstreamConcurrency, 0, 1e9},
		{"CONCURRENCY", "6", &c.Concurrency, 1, 1e9}, {"RPM", "60", &c.RPM, 1, 1e9},
		{"QUEUE_MS", "0", &c.Queue, 0, 3000}, {"UPSTREAM_RPM", "0", &c.UpRPM, 0, 1e12},
		{"UPSTREAM_TPM", "0", &c.UpTPM, 0, 1e12}, {"PG_POOL_SIZE", "16", &c.Pool, 1, 64},
	}
	for _, v := range values {
		n, e := strconv.ParseInt(env(v.name, v.def), 10, 64)
		if e != nil || n < v.low || n > v.high {
			return c, invalid
		}
		*v.dst = n
	}
	if upstreamConcurrency > 0 {
		c.Max = min(c.Max, upstreamConcurrency)
	}
	var extra []provider
	if json.Unmarshal([]byte(env("UPSTREAMS_JSON", "[]")), &extra) != nil || len(extra) > 99 {
		return c, invalid
	}
	primary := provider{ID: "primary", Name: "主渠道", URL: env("UPSTREAM_URL", officialURL), KeyEnv: "DEEPSEEK_API_KEY"}
	if keys := os.Getenv("ORBIT_EXTRA_KEYS"); keys != "" {
		primary.KeyEnvs = strings.Split(keys, ",")
	}
	c.Channels = map[string]provider{}
	for _, p := range append([]provider{primary}, extra...) {
		u, e := url.Parse(p.URL)
		if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !channelID.MatchString(p.ID) || c.Channels[p.ID].ID != "" || p.Name == "" || len(p.KeyEnvs) > 99 {
			return c, invalid
		}
		seen := map[string]bool{}
		for _, name := range append([]string{p.KeyEnv}, p.KeyEnvs...) {
			k := os.Getenv(name)
			if !keyEnv.MatchString(name) || k == "" || strings.ContainsAny(k, "\r\n") || seen[k] {
				return c, invalid
			}
			seen[k] = true
			p.keys = append(p.keys, k)
		}
		if p.BalancePath == "" && u.Host == "api.deepseek.com" {
			p.BalancePath = "/user/balance"
		}
		if p.BalancePath != "" {
			if !regexp.MustCompile(`^/[a-zA-Z0-9_/-]+$`).MatchString(p.BalancePath) {
				return c, invalid
			}
			p.balanceURL = "https://" + u.Host + p.BalancePath
		}
		c.Channels[p.ID] = p
		c.IDs = append(c.IDs, p.ID)
	}
	var reference struct {
		Reference Object
		Vendors   map[string]string
	}
	data, e := os.ReadFile("internal/orbit/reference.json")
	if e != nil || json.Unmarshal(data, &reference) != nil || reference.Reference == nil {
		return c, errors.New("模型参考目录缺失")
	}
	c.Reference, c.Vendors = reference.Reference, reference.Vendors
	return c, nil
}
