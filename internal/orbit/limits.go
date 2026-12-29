package orbit

import (
	"context"
	"time"

	"github.com/redis/go-redis/v9"
)

// The Redis key names and lease encoding also work with the v1 gateway.
const redisClock = `
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
`

var hits = redis.NewScript(`
local count=redis.call('INCR',KEYS[1])
if count==1 then redis.call('PEXPIRE',KEYS[1],60000) end
return count`)
var acquire = redis.NewScript(redisClock + `
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now)
if redis.call('ZCARD',KEYS[1])>=tonumber(ARGV[1]) then return 0 end
redis.call('ZADD',KEYS[1],now+240000,ARGV[2])
redis.call('PEXPIRE',KEYS[1],241000)
return 1`)
var charge = redis.NewScript(redisClock + `
local used=tonumber(redis.call('GET',KEYS[2]) or '0')
for _,entry in ipairs(redis.call('ZRANGEBYSCORE',KEYS[1],'-inf',now-60000)) do
 used=used-tonumber(string.match(entry,'^%d+'))
end
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',now-60000)
if redis.call('ZCARD',KEYS[1])==0 then used=0 end
used=math.max(0,used)
local rpm,tpm,tokens=tonumber(ARGV[1]),tonumber(ARGV[2]),tonumber(ARGV[3])
redis.call('SET',KEYS[2],used,'PX',62000)
if (rpm>0 and redis.call('ZCARD',KEYS[1])>=rpm) or (tpm>0 and used+tokens>tpm) then return 0 end
redis.call('ZADD',KEYS[1],now,ARGV[3]..':'..ARGV[4])
redis.call('PEXPIRE',KEYS[1],61000)
redis.call('INCRBY',KEYS[2],tokens)
return 1`)

func (s *server) eval(ctx context.Context, script *redis.Script, keys []string, args ...any) int64 {
	n, e := script.Run(ctx, s.redis, keys, args...).Int64()
	require(e == nil, 503, "限流服务暂不可用")
	return n
}
func (s *server) hit(ctx context.Context, bucket string, limit int64) {
	require(s.eval(ctx, hits, []string{"orbit:rate:v1:" + hash(bucket)}) <= limit, 429, "请求过于频繁")
}
func (s *server) enter(ctx context.Context) func() {
	n := s.waiting.Add(1)
	defer s.waiting.Add(-1)
	require(n <= 2*s.Max, 429, "请求排队已满")
	id, key, until := secret(), s.Scope+"slots", now()+s.Queue
	for s.eval(ctx, acquire, []string{key}, s.Max, id) == 0 {
		remaining := until - now()
		require(remaining > 0, 429, "并发已达上限")
		select {
		case <-ctx.Done():
			panic(problem{499, "请求已取消"})
		case <-time.After(time.Duration(min(50, remaining)) * time.Millisecond):
		}
	}
	s.active.Add(1)
	return func() {
		s.active.Add(-1)
		s.redis.ZRem(context.Background(), key, id)
	}
}
func (s *server) charge(ctx context.Context, tokens int64) {
	if s.UpRPM > 0 || s.UpTPM > 0 {
		require(s.eval(ctx, charge, []string{s.Scope + "minute", s.Scope + "tokens"}, s.UpRPM, s.UpTPM, tokens, secret()) == 1, 429, "官方账户分钟配额不足")
	}
}
