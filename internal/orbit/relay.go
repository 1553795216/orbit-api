package orbit

import (
	"bufio"
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"slices"

	"strings"
	"syscall"
	"time"
)

var bearer = regexp.MustCompile(`^Bearer (sk-(?:orb|lc)-[a-zA-Z0-9_-]{43})$`)
var upstreamID = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,160}$`)

func authenticate(r *http.Request) string {
	k := bearer.FindStringSubmatch(r.Header.Get("Authorization"))
	require(len(k) == 2, 401, "请提供有效的 API Key")
	return hash(k[1])
}
func (s *server) models(ctx context.Context, digest string) Object {
	d := db{ctx, s.pool}
	row := d.one(`SELECT k.model,g.models FROM keys k JOIN accounts a ON a.id=k.uid
 LEFT JOIN memberships m ON m.uid=a.id LEFT JOIN customer_groups g ON g.name=m.group_name
 WHERE k.digest=$1 AND k.active=1 AND a.active=1 AND (k.expires=0 OR k.expires>$2)`, digest, now())
	require(row != nil, 401, "无效或已停用的 API Key")
	var allowed []string
	if row["models"] != nil {
		must(json.Unmarshal([]byte(asJSON(row["models"])), &allowed))
	}
	data := []Object{}
	for _, id := range s.ModelOrder {
		if row["model"] != nil && row["model"] != "" && row["model"] != id || len(allowed) > 0 && !slices.Contains(allowed, id) {
			continue
		}
		vendor := s.Vendors[id]
		if vendor == "" {
			vendor = "orbit"
		}
		data = append(data, Object{"id": id, "object": "model", "owned_by": vendor})
	}
	return Object{"object": "list", "data": data}
}

var allowedParams = strings.Fields("model messages stream max_tokens temperature top_p stop tools tool_choice response_format frequency_penalty presence_penalty thinking reasoning_effort stream_options")

func (s *server) validate(b Object) (string, bool, Usage) {
	model, _ := b["model"].(string)
	_, ok := s.Models[model]
	require(ok, 400, "暂不支持此模型")
	for k := range b {
		require(slices.Contains(allowedParams, k), 400, "不支持的请求参数")
	}
	stream, valid := b["stream"].(bool)
	if _, exists := b["stream"]; exists {
		require(valid, 400, "请检查 stream")
	}
	tokens := int64(4096)
	if v, exists := b["max_tokens"]; exists {
		n, ok := v.(json.Number)
		require(ok, 400, "请检查 max_tokens")
		tokens, _ = n.Int64()
		require(tokens >= 1 && tokens <= 65536, 400, "请检查 max_tokens")
	}
	msgs, _ := b["messages"].([]any)
	require(len(msgs) > 0 && len(msgs) <= 256, 400, "请提供对话内容")
	for _, v := range msgs {
		m := object(v)
		role, _ := m["role"].(string)
		_, text := m["content"].(string)
		_, tools := m["tool_calls"].([]any)
		require((role == "system" || role == "user" || role == "assistant" || role == "tool") && (text || role == "assistant" && tools), 400, "仅支持文本对话及函数调用")
	}
	tools, valid := b["tools"].([]any)
	if b["tools"] != nil {
		require(valid, 400, "请提供工具数组")
	}
	for _, v := range tools {
		require(object(v)["type"] == "function", 400, "仅支持 function 工具")
	}
	b["max_tokens"] = tokens
	if stream {
		b["stream_options"] = Object{"include_usage": true}
	} else {
		delete(b, "stream_options")
	}
	return model, stream, Usage{Input: int64(len(asJSON(b)) + 128*(len(msgs)+len(tools)) + 512), Output: tokens}
}

func (s *server) chat(w http.ResponseWriter, r *http.Request, digest string, b Object) {
	model, stream, worst := s.validate(b)
	call := s.reserve(r.Context(), digest, model, worst)
	w.Header().Set("X-Request-Id", call.ID)
	// Continue reading the provider's metering frames after a downstream disconnect.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 180*time.Second)
	defer cancel()
	var a attempt
	var ref string
	var finished, started bool
	finish := func(state string, u Usage) bool {
		finished = true // Never run a second settlement after an uncertain SQL commit.
		t, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		var ok bool
		s.tx(t, func(d db) { ok = settle(d, call.ID, state, u, ref, a, 0, "") })
		return ok
	}
	defer func() {
		if v := recover(); v != nil {
			if started {
				defer func() {
					recover()
					io.WriteString(w, "data: {\"error\":{\"message\":\"请求中断，请按请求编号核对账单\"}}\n\n")
				}()
			}
			if !finished {
				state := "failed"
				if a.channel != "" {
					state = "review"
				}
				finish(state, Usage{})
			}
			if !started {
				panic(v)
			}
		}
	}()
	remember := func(id string) {
		if ref != "" || !upstreamID.MatchString(id) {
			return
		}
		ref = id
		if stream {
			_, _ = s.pool.Exec(ctx, "UPDATE calls SET upstream=$2 WHERE id=$1 AND state='pending'", call.ID, ref)
		}
	}
	var resp *http.Response
	for {
		p := s.Channels[call.Channel]
		idx := int64(0)
		if len(p.keys) > 1 {
			n, e := s.redis.Incr(ctx, s.Scope+"key:"+p.ID).Result()
			require(e == nil, 503, "密钥池暂不可用")
			idx = (n - 1) % int64(len(p.keys))
		}
		b["model"] = call.Target
		req, e := http.NewRequestWithContext(ctx, "POST", p.URL, strings.NewReader(asJSON(b)))
		must(e)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+p.keys[idx])
		require(r.Context().Err() == nil, 499, "请求已取消")
		s.charge(ctx, worst.Input+worst.Output)
		a = attempt{channel: p.ID, start: now()}
		resp, e = s.client.Do(req)
		if e != nil {
			var cert *tls.CertificateVerificationError
			if errors.As(e, &cert) {
				log.Printf("upstream TLS validation failed channel=%s cause=%T", p.ID, cert.Err)
			} else {
				var errno syscall.Errno
				if errors.As(e, &errno) {
					log.Printf("upstream transport failure channel=%s errno=%d", p.ID, errno)
				} else {
					log.Printf("upstream transport failure channel=%s type=%T", p.ID, e)
				}
			}
		}
		require(e == nil, 502, "上游超时或响应异常，请按请求编号核对账单")
		a.status = int64(resp.StatusCode)
		// Only explicit rejections can move the same hold to a different channel.
		if a.status != 401 && a.status != 402 && a.status != 429 {
			break
		}
		resp.Body.Close()
		if !s.handoff(ctx, call, a) {
			break
		}
		a = attempt{}
	}
	defer resp.Body.Close()
	remember(resp.Header.Get("X-Request-Id"))
	if a.status < 200 || a.status >= 300 {
		state := "failed"
		if a.status >= 500 || a.status == 408 {
			state = "review"
		}
		finish(state, Usage{})
		if a.status == 400 || a.status == 422 || a.status == 429 {
			panic(problem{int(a.status), "上游未接受请求，请检查参数或稍后重试"})
		}
		panic(problem{502, "上游暂不可用"})
	}
	var usage Usage
	var seen bool
	parse := func(data []byte) map[string]json.RawMessage {
		var item map[string]json.RawMessage
		require(json.Unmarshal(data, &item) == nil && item != nil && (item["error"] == nil || string(item["error"]) == "null"), 502, "上游响应异常")
		var id string
		if json.Unmarshal(item["id"], &id) == nil {
			remember(id)
		}
		if raw := item["usage"]; raw != nil && string(raw) != "null" {
			usage, seen = parseUsage(raw)
			require(seen, 502, "用量不完整，请联系管理员核对")
		}
		if call.Target != model {
			item["model"] = json.RawMessage(asJSON(model))
		}
		return item
	}
	if !stream {
		const limit = 16 << 20
		raw, e := io.ReadAll(io.LimitReader(resp.Body, limit+1))
		require(e == nil && len(raw) <= limit, 502, "上游响应异常")
		item := parse(raw)
		var choices []json.RawMessage
		require(json.Unmarshal(item["choices"], &choices) == nil && len(choices) > 0 && seen, 502, "上游响应或用量异常")
		require(finish("ok", usage), 502, "用量异常，待核对")
		send(w, 200, item)
		return
	}
	require(strings.Contains(resp.Header.Get("Content-Type"), "text/event-stream"), 502, "上游流格式异常")
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("X-Accel-Buffering", "no")
	scan := bufio.NewScanner(resp.Body)
	scan.Buffer(make([]byte, 8192), 4<<20)
	ended, connected := false, true
	rc := http.NewResponseController(w)
	for scan.Scan() {
		line := scan.Bytes()
		if !bytes.HasPrefix(line, []byte("data:")) {
			continue
		}
		raw := bytes.TrimSpace(line[5:])
		if string(raw) == "[DONE]" {
			ended = true
			break
		}
		item := parse(raw)
		if connected {
			started = true
			rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
			_, err := io.WriteString(w, "data: "+asJSON(item)+"\n\n")
			connected = err == nil && rc.Flush() == nil
		}
	}
	require(ended && seen, 502, "流缺少结算信息")
	require(finish("ok", usage), 502, "用量异常，待核对")
	if connected {
		rc.SetWriteDeadline(time.Now().Add(10 * time.Second))
		io.WriteString(w, "data: [DONE]\n\n")
	}
}
