package orbit

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

type server struct {
	config
	pool                     *pgxpool.Pool
	redis                    *redis.Client
	client                   *http.Client
	active, waiting, hashing atomic.Int64
	siteName                 atomic.Pointer[string]
	statusMu                 sync.Mutex
	snapshot                 Object
}
type problem struct {
	status  int
	message string
}

func require(ok bool, status int, msg string) {
	if !ok {
		panic(problem{status, msg})
	}
}
func must(err error) {
	if err != nil {
		panic(err)
	}
}
func str(v any) string {
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}
func asJSON(v any) string { data, e := json.Marshal(v); must(e); return string(data) }
func object(v any) Object { o, _ := v.(Object); return o }
func send(w http.ResponseWriter, status int, v any) {
	data := asJSON(v)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	io.WriteString(w, data)
}
func decode(data []byte) Object {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var obj Object
	require(dec.Decode(&obj) == nil && obj != nil && dec.Decode(new(any)) == io.EOF, 400, "请发送 JSON 对象")
	return obj
}
func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; style-src 'self' 'unsafe-inline'")
	defer func() {
		if v := recover(); v != nil {
			p, ok := v.(problem)
			if !ok {
				if err, yes := v.(error); yes && errors.Is(err, context.Canceled) && r.Context().Err() != nil {
					return
				}
				p = problem{500, "服务异常"}
				if pg, yes := v.(*pgconn.PgError); yes && pg.Code == "23505" {
					p = problem{409, "名称或交易单号已存在，请勿重复提交"}
				} else {
					log.Printf("request failed type=%T request=%s", v, h.Get("X-Request-Id"))
				}
			}
			err := Object{"message": p.message}
			if id := h.Get("X-Request-Id"); id != "" {
				err["request_id"] = id
			}
			send(w, p.status, Object{"error": err})
		}
	}()
	require(r.Host == s.Host, 403, "域名不匹配")
	path := r.URL.RequestURI()
	ctx := r.Context()
	if path == "/healthz" {
		t, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		ok := s.redis.Ping(t).Err() == nil && s.pool.Ping(t) == nil
		code := 200
		if !ok {
			code = 503
		}
		send(w, code, Object{"ok": ok})
		return
	}
	if s.Replica && s.siteName.Load() == nil {
		must(s.loadSite(ctx))
	}
	pending := s.siteName.Load() == nil
	setupAction := !s.Replica && (path == "/api/setup" || path == "/api/setup-email")
	if pending {
		if !s.Replica && r.Method == http.MethodGet {
			switch path {
			case "/api/setup/status":
				t, cancel := context.WithTimeout(ctx, 3*time.Second)
				defer cancel()
				send(w, 200, Object{"postgres": s.pool.Ping(t) == nil, "redis": s.redis.Ping(t).Err() == nil, "emailAuth": s.Email != nil})
				return
			case "/setup", "/setup.css", "/setup.js", "/mark.svg":
				require(static(w, r), 404, "页面不存在")
				return
			}
			if !strings.HasPrefix(r.URL.Path, "/api/") && !strings.HasPrefix(r.URL.Path, "/v1/") {
				http.Redirect(w, r, "/setup", http.StatusSeeOther)
				return
			}
		}
		require(setupAction, 503, "平台尚未完成初始化")
	} else {
		if !s.Replica && r.URL.Path == "/setup" && r.Method == http.MethodGet {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		require(!setupAction && path != "/api/setup/status", 404, "接口不存在")
	}
	if !s.Replica && r.Method == "GET" && static(w, r) {
		return
	}
	api := strings.HasPrefix(path, "/api/") && !s.Replica
	chat := path == "/v1/chat/completions"
	require(r.Method == "POST" && (api || chat) || r.Method == "GET" && path == "/v1/models", 404, "接口不存在")
	if api {
		require(r.Header.Get("X-LC-Console") == "1" && (r.Header.Get("Origin") == "" || r.Header.Get("Origin") == s.Origin), 403, "来源校验失败")
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if real := r.Header.Get("X-Real-IP"); s.Proxy && net.ParseIP(real) != nil {
		ip = real
	}
	bucket, limit, size := "gateway:", int64(1200), int64(524288)
	if api {
		bucket, limit, size = "console:", 300, 8192
		switch path {
		case "/api/email-send":
			bucket, limit = "mail:", 10
		case "/api/staff-create", "/api/staff-edit", "/api/staff-reset", "/api/staff-access",
			"/api/setup", "/api/setup-email", "/api/login", "/api/apply", "/api/activate", "/api/password", "/api/email-bind", "/api/password-reset", "/api/mfa", "/api/mfa-start", "/api/mfa-disable":
			bucket, limit = "auth:", 12
			n := s.hashing.Add(1)
			defer s.hashing.Add(-1)
			require(n <= 4, 429, "请求过于频繁")
		}
	}
	s.hit(ctx, bucket+ip, limit)
	var body Object
	if r.Method == "POST" {
		data, e := io.ReadAll(io.LimitReader(r.Body, size+1))
		require(e == nil && int64(len(data)) <= size, 413, "请求内容过大")
		body = decode(data)
	}
	if setupAction {
		send(w, 200, s.setup(w, r, body, ip))
		return
	}
	if api {
		send(w, 200, s.console(w, r, path[5:], body, ip))
		return
	}
	digest := authenticate(r)
	if !chat {
		send(w, 200, s.models(ctx, digest))
		return
	}
	release := s.enter(ctx)
	defer release()
	s.chat(w, r, digest, body)
}

func static(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	name := strings.TrimPrefix(path, "/")
	switch path {
	case "/", "/models", "/pricing", "/playground", "/docs", "/login", "/register":
		name = "portal.html"
	case "/setup":
		name = "setup.html"
	case "/setup.html":
		return false
	case "/console", "/admin":
		name = "index.html"
	default:
		if name == "" || strings.ContainsAny(name, "/\\") || strings.HasPrefix(name, ".") {
			return false
		}
		switch filepath.Ext(name) {
		case ".js", ".css", ".svg", ".png", ".txt", ".wasm", ".splinecode", ".html":
		default:
			return false
		}
	}
	f, e := os.Open(filepath.Join("public", name))
	if e != nil {
		return false
	}
	defer f.Close()
	h := w.Header()
	if path == "/" {
		h.Set("Link", "</robot.js>; rel=modulepreload, </spline-runtime.js>; rel=modulepreload, </robot.splinecode>; rel=preload; as=fetch; crossorigin")
		h.Set("Content-Security-Policy", h.Get("Content-Security-Policy")+"; img-src 'self' data: blob:; media-src 'self' data: blob:; script-src 'self' 'wasm-unsafe-eval'")
	} else if name == "portal.html" || name == "index.html" {
		h.Set("Content-Security-Policy", h.Get("Content-Security-Policy")+"; img-src 'self' data:")
	}
	typ := mime.TypeByExtension(filepath.Ext(name))
	if typ == "" {
		typ = "application/octet-stream"
	}
	h.Set("Content-Type", typ)
	switch name {
	case "robot.splinecode", "robot.js", "spline-runtime.js", "bevel.js", "bevel.wasm", "process.js", "process.wasm":
		h.Set("Cache-Control", "public,max-age=3600")
	}
	io.Copy(w, f)
	return true
}

func Run(parent context.Context) error {
	c, e := readConfig()
	if e != nil {
		return e
	}
	ctx, stop := context.WithCancel(parent)
	defer stop()
	if !c.Replica {
		c.Email, e = configureEmail()
		if e != nil {
			return e
		}
		if c.Email != nil {
			if c.Email.testMailbox {
				if env("HOST", "127.0.0.1") != "127.0.0.1" || c.Host != "127.0.0.1:"+env("PORT", "3180") {
					return errors.New("测试邮箱仅限本机")
				}
				c.Origin = "http://" + c.Host
			}
			c.Email.start(ctx)
		}
	}
	pool, e := openPool(ctx, c)
	if e != nil {
		return errors.New("PostgreSQL 配置错误")
	}
	defer pool.Close()
	opts, e := redis.ParseURL(os.Getenv("REDIS_URL"))
	if e != nil {
		return errors.New("REDIS_URL 无效")
	}
	opts.MaxRetries = -1
	opts.ReadTimeout = 2 * time.Second
	opts.WriteTimeout = 2 * time.Second
	cache := redis.NewClient(opts)
	defer cache.Close()
	if cache.Ping(ctx).Err() != nil {
		return errors.New("Redis 连接失败")
	}
	guard, e := initialize(ctx, pool, c)
	if errors.Is(e, errAuthKey) {
		return e
	}
	if e != nil {
		return fmt.Errorf("数据库启动失败，请确认主节点锁、迁移和管理员配置 (%T)", e)
	}
	defer guard.Close(context.Background())
	tr := http.DefaultTransport.(*http.Transport).Clone()
	if path := os.Getenv("UPSTREAM_CA_FILE"); path != "" {
		pem, e := os.ReadFile(path)
		roots := x509.NewCertPool()
		if e != nil || !roots.AppendCertsFromPEM(pem) {
			return errors.New("上游 CA 文件无效")
		}
		tr.TLSClientConfig = &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}
	}
	// Bound simultaneous cold handshakes, not active streams. A burst of 1,000
	// new sockets can overflow an upstream's accept queue before TLS is ready.
	handshakes := make(chan struct{}, 32)
	tr.DialTLSContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		select {
		case handshakes <- struct{}{}:
			defer func() { <-handshakes }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		dialer := tls.Dialer{NetDialer: &net.Dialer{Timeout: 10 * time.Second}, Config: tr.TLSClientConfig}
		return dialer.DialContext(ctx, network, addr)
	}
	tr.MaxIdleConns = 1024
	tr.MaxIdleConnsPerHost = 512
	s := &server{config: c, pool: pool, redis: cache, client: &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if e = s.loadSite(ctx); e != nil {
		return errors.New("无法读取安装状态")
	}
	if !s.Replica && s.siteName.Load() == nil {
		log.Print("平台等待初始化，请在主节点执行 orbit setup-token 并访问 /setup")
	}
	defer tr.CloseIdleConnections()
	srv := http.Server{Addr: net.JoinHostPort(env("HOST", "127.0.0.1"), env("PORT", "3180")), Handler: s, ReadHeaderTimeout: 15 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: 90 * time.Second, WriteTimeout: 210 * time.Second}
	listener, e := net.Listen("tcp", srv.Addr)
	if e != nil {
		return e
	}
	log.Printf("Orbit Go listening on %s", srv.Addr)
	finished := make(chan error, 1)
	go func() { finished <- srv.Serve(listener) }()
	if !s.Replica {
		go s.maintenance(ctx)
	}
	pulse := time.NewTicker(10 * time.Second)
	defer pulse.Stop()
	for {
		select {
		case e := <-finished:
			return e
		case <-pulse.C:
			ping, cancel := context.WithTimeout(ctx, 4*time.Second)
			e = guard.Ping(ping)
			cancel()
			if e != nil {
				stop()
			}
		case <-ctx.Done():
			drain, cancel := context.WithTimeout(context.Background(), 210*time.Second)
			defer cancel()
			return srv.Shutdown(drain)
		}
	}
}
