# Orbit API 的 Go 后端

Go 1.26 程序直接处理官网静态资源、管理接口、客户接口、鉴权、计费和模型转发。生产容器只需要 Go 二进制和站点资源。Node.js 保留用于旧版服务、SQLite 演示、迁移工具和测试。当前支持 OpenAI 兼容的文本对话、函数调用、SSE 和模型列表。新增分组与路由设置只在 Go 服务中生效。

## 先在隔离环境验证

在仓库根目录执行。集成测试使用 Node 24、已安装的项目依赖、OpenSSL、Go 1.26 和 Docker。测试会自动创建临时 PostgreSQL 16、Redis 7 及本地模拟 HTTPS 上游，使用虚拟账户，结束后清理容器。纯容器启动验证只需要 Docker Compose 和 OpenSSL。

```sh
go mod verify
go test -race ./...
go vet ./...
sh tests/go/run.sh
sh tests/go/compose.sh
```

可选测试开关可以组合。浏览器回归需要本机可用的 Playwright 和 Chrome。

```sh
LEGACY=1 sh tests/go/run.sh
UI=1 sh tests/go/run.sh
GOLOAD=1 sh tests/go/run.sh
```

压测使用单个 Go 进程、真实 PostgreSQL 和 Redis、5 秒模拟 SSE。先同时发送 1,200 次请求，检查 1,000 次成功和 200 次 429，再让 1,000 个客户端各连续调用 5 次。测试核对 5,000 个独立账户、6,000 笔成功账单、冻结释放、客户余额及密钥累计消费。该场景没有经过 Caddy、公网或官方供应商。

## 配置与启动

启用邮箱登录前先阅读 [腾讯云 SES 与双重验证](email-auth.md)。启用后，旧的 Node.js 服务无法接管该账本，回退应使用支持邮箱认证的 Go 版本并保留原认证密钥。

1. 从项目根目录使用已有的私有 `.env` 和 `rates.json`。新环境可以分别复制 `.env.example`、`rates.example.json` 作为模板。仅启用供应商实际开通的模型，核对采购成本、缓存口径和销售价格。示例目录不代表上游权限。私密配置禁止提交。
2. 配置 `DOMAIN`、首次创建管理员用的 `ADMIN_PASSWORD`、`DEEPSEEK_API_KEY`、`UPSTREAM_URL`、独立随机的 `POSTGRES_PASSWORD` 与 `REDIS_PASSWORD`。Compose 连接串中的密码建议用十六进制，避免 URL 特殊字符。密码须符合原密码规则，管理员首次密码长度为 12 至 128。
3. 在专用新环境，或已完成下方迁移检查的环境，用以下命令代替旧版启动命令。不要叠加 `compose.scale.yaml`。只启动私有服务时不开放 80 和 443 端口。

```sh
export COMPOSE_FILE=compose.yaml:compose.infra.yaml:compose.go.yaml
docker compose config --quiet
docker compose build relay
docker compose up -d --no-build --wait relay replica
docker compose ps
```

确认 DNS、TLS、准入规则和真实账户配额后才启动 `edge`。Caddy 将 `/v1/*` 分给两个节点，官网及 `/api/*` 只交给主节点。主节点与副本都必须使用相同的费率文件、上游、Redis、配额配置和 `LIMIT_SCOPE`。探活使用带正确 Host 的 `/healthz`。只在可信代理后启用 `TRUST_PROXY=1`，禁止直接暴露网关端口。

直接运行时，先向进程环境注入 `DATABASE_URL`、`REDIS_URL`、`PUBLIC_ORIGIN=https://实际域名` 以及上述业务配置。Go 不自动加载 .env。启动命令为 `go run ./cmd/orbit`，默认监听 127.0.0.1:3180。须由 HTTPS 入口代理以使用 Secure 登录 Cookie。可用 `RELAY_ONLY=1` 启动纯转发副本。仅当所有上游都使用自建 CA 时配置 `UPSTREAM_CA_FILE`，该 PEM 会替代系统根证书。

## 运营中心

- **客户分组**支持新建、编辑、分配和解除分配。客户销售比例与所在分组取较低值，分组 RPM 和并发替代账户默认限制，同一客户的多把密钥共享配额。模型列表留空开放全部，填写后与密钥模型限制取交集。
- **渠道管理 → 路由规则**可以设置用户分组、同级权重和模型映射。分组留空对所有客户开放。模型映射留空按原名转发所有模型，填写后只允许列出的公开模型。每行格式为 `公开模型名 = 上游模型名`。数字较小的优先级先选，同级按权重随机选择，停用、冷却或超出预算的渠道跳过。
- **密钥池**由服务端注入。主渠道默认使用 `DEEPSEEK_API_KEY`，可用 `ORBIT_EXTRA_KEYS=ORBIT_KEY_TWO,ORBIT_KEY_THREE` 追加环境变量名。备用渠道沿用 `UPSTREAMS_JSON` 的 `keyEnv`，可以再提供 `keyEnvs` 字符串数组。各节点通过 Redis 轮询，后台只展示数量。健康状态、预算与冷却按渠道生效，余额查询使用第一把密钥。新增渠道和轮换上游密钥需要更新环境并重启节点。
- **配额**沿用全站 `MAX_CONCURRENCY` 与 `UPSTREAM_CONCURRENCY` 较小值，后者为 0 时仅使用全站限制。`UPSTREAM_RPM`、`UPSTREAM_TPM` 对同一作用域的所有渠道共享，每次外发按保守估算计入。多个官方账户暂未各自独立限流。
- **防止倒挂**默认逐项检查客户折后销售价和渠道调整后成本，任一项低于成本便跳过该渠道。若全部不合格则在发往上游前返回 503，整笔预占回滚。仅在明确授权全站补贴时设置 `ALLOW_BELOW_COST=1`。当前按缓存命中、普通输入、输出三项计费，长上下文阶梯和额外缓存写入费用仍需单独评估。
- **故障处理**仅在上游明确返回 401、402、429 且尚未下发内容时切换到其他符合条件的渠道。连接结果不明、上游 5xx、流缺少结束标记或缺少可信用量时，保留预占并进入待核账。超过 10 分钟的悬挂请求由主节点巡检。人工复核依据原始费率快照，结算成功后才返回 SSE 结束标记。

## 旧版切换与回退

1. 先在账本副本验证。记录旧镜像、配置、账户余额、密钥累计消费、待核账和冻结金额。备份 PostgreSQL 并验证可恢复性。仍在使用 SQLite 的环境先按 README 的迁移流程离线导入，确认账户和流水一致。Go 不读取 SQLite 作为业务账本。
2. 暂停外部新请求，排空在途调用，停止旧主节点和所有副本。保留原 Compose 项目名、卷和数据库地址。禁止新旧网关混合转发，旧版不会执行分组与路由限制。
3. Go 主节点在事务内检查原有表，新增 `customer_groups`、`memberships`、`route_rules`。复用原账户、会话、密钥摘要、价格、账单、充值与审计数据。独占启动时残留的 pending 会标记为 review 并保留预占。主节点健康后再启动副本。
4. 放量前核对原客户登录、模型列表、销售价、历史记录及余额，验证一个受控测试账户的普通和流式调用。官方渠道的验证会产生费用。检查平台与供应商用量、账本和退款情况，再恢复正常访问。
5. 回退前再次排空请求并保存新账本。仅在未启用邮箱认证且新版限制已在旧版等效落实时，才可回退到旧认证版本。停止 Go 节点并恢复对应镜像及配置，继续使用当前账本。切勿用旧备份直接覆盖切换后的新交易。不要对业务环境执行清卷命令。

## 开发入口

| 子系统 | 文件 |
|---|---|
| 启动与安全检查 | `cmd/orbit/main.go`、`internal/orbit/server.go`、`config.go` |
| PostgreSQL、钱包、预占和复核 | `db.go`、`schema.sql`、`wallet.go`、`ledger.go`、`billing.go` |
| 转发、限流、余额与巡检 | `relay.go`、`limits.go`、`maintenance.go` |
| 会话、门户和管理员 | `auth.go`、`views.go`、`admin.go`、`public/operations.js` |

公开目录参考价由 `node tests/go/catalog.mjs` 从原始公开目录提取到 `internal/orbit/reference.json`。更改目录后重新生成并执行集成测试。不要将采购费率放入这个文件。
