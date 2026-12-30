# 良策API 部署指南

默认的 `Dockerfile` 在 Go 1.26 构建阶段编译程序，最终 Alpine 镜像以 UID 1000 运行。Compose 启动 Caddy、一个 Go 主节点、PostgreSQL 16 和 Redis 7。两个构建阶段的基础镜像按 SHA-256 摘要锁定，升级时同步更新标签和摘要并重新执行容器测试。只有 Caddy 发布端口。主节点负责门户、认证、计费、后台和 API 转发。

## 新服务器

按 [README 快速开始](../README.md#快速开始) 准备 `.env` 和 `rates.json`。Compose 会注入内部数据库和 Redis 地址，两个密码应分别使用随机十六进制字符串。使用网页向导时将 `ADMIN_PASSWORD` 留空。确保 UID 1000 可读取费率文件。启用邮箱前阅读 [SES 配置和密钥备份](email-auth.md)。

可先只启动内部服务完成检查，再开放入口。

```sh
docker compose config --quiet
docker compose up -d --build --wait relay
docker compose exec -T relay sh -c 'wget -q -O - --header="Host: $DOMAIN" http://127.0.0.1:3180/healthz'
docker compose up -d --wait edge
docker compose ps
docker compose logs --tail=80 relay edge
```

探活成功会返回 `{"ok":true}`。若失败，检查数据库连接、Redis 密码、费率文件、域名与上游配置。Caddy 需要域名 DNS 与 80、443 端口可达才能自动签发证书。只在可信代理后设置 `TRUST_PROXY=1`。

## 网页初始化与密码重置

**首次安装**。主节点启动后，空库会将网页访问引导到 `/setup`。此时 `/healthz` 只检查 PostgreSQL 和 Redis 的连通性，业务接口与模型转发尚未开放。在服务器项目目录执行以下命令。

```sh
docker compose exec relay /app/orbit setup-token
```

1. 打开 `https://你的域名/setup`，确认 PostgreSQL 和 Redis 均显示已连接。粘贴命令输出的凭证。凭证 30 分钟内有效，重新运行命令会立即作废旧凭证。
2. 设置平台名（默认 `良策API`）、管理员账户（默认 `superadmin`）和 12 至 128 位密码。账户名可用 4 至 40 位英文字母、数字、点、横线或下划线。请将账户名和密码存入密码管理器。
3. 邮箱选填。已启用 SES 时，填写邮箱后需验证，之后使用邮箱和密码登录。留空的管理员可选择「原账户名登录」。未启用 SES 时，邮箱只作联系信息，后续启用 SES 仍需在个人设置中验证绑定。身份验证器默认关闭。
4. 按需取消「开放用户注册」，超级管理员可稍后在后台「注册与安全」修改。点击「完成初始化并进入后台」后自动登录。安装凭证立即失效，再次打开 `/setup` 会转到 `/login`。

已有站点升级时，主节点会将旧版默认平台名统一更新为「良策API」。自行设置的其他名称、账户和密码保持不变。

**自动部署**。在空库首次启动前设置 `ADMIN_PASSWORD`（12 至 128 位），服务会自动创建管理员并跳过向导。账户名默认 `admin`，可用 `ADMIN_USERNAME` 指定。首次登录后修改密码，清空配置中的初始密码，并运行 `docker compose up -d --force-recreate relay`。若已启动副本，请同时更新副本。已有管理员时不会重设账户或密码。如果已有客户却缺少管理员，服务会停止初始化，请先核查数据库和备份。

**重置管理员密码**。在主节点执行下方命令，将 `superadmin` 换成实际管理员账户名，即使使用邮箱登录也要填写账户名。可用于已启用的管理员和超级管理员，不改变账户角色。不要把安装凭证或密码写入日志、工单或版本库。

```sh
docker compose exec relay /app/orbit reset-admin-password superadmin
```

命令会输出一次随机新密码，撤销该管理员的全部网页登录会话和未用邀请，并写入审计记录。已绑定邮箱、已启用的身份验证器和 API 密钥保持不变。请用新密码登录后在个人设置中修改密码。

直接运行 Go 时，请在项目根目录向命令注入主节点相同的 `DATABASE_URL`，分别使用 `go run ./cmd/orbit setup-token` 和 `go run ./cmd/orbit reset-admin-password superadmin`。

## 本机调试与登录回跳

安装完成后直接访问 `/login`。系统会在进入后台前确认浏览器能回传登录凭证。如果提示未保留登录状态，请允许本站使用 Cookie，并检查浏览器地址与 `PUBLIC_ORIGIN` 的协议、域名和端口是否一致。无需重新初始化或重置密码。

正式部署沿用 HTTPS 和带 `Secure` 的 `__Host-lc` Cookie。部分浏览器在本机 HTTP 页面也会拒绝此 Cookie。仅在本机独立运行 Go 时，可在准备好数据库、Redis 和其余配置后使用以下命令。

```sh
HOST=127.0.0.1 PORT=3196 LOCAL_HTTP=1 PUBLIC_ORIGIN=http://localhost:3196 go run ./cmd/orbit
```

本机 HTTP 仅接受带端口的 `localhost` 或 `127.0.0.1`。始终使用配置中的同一地址访问。使用 Docker 调试时，在本地 Compose 覆盖文件的 `relay.environment` 显式配置 `LOCAL_HTTP` 和 `PUBLIC_ORIGIN`。让代理仅在 `127.0.0.1` 发布对应端口，转发原始 Host 和 Origin。切换协议后需重新登录。请勿将本机 HTTP 配置用于公网服务。

## 两级管理员权限

首次安装和自动部署创建的都是超级管理员。已有的管理员沿用原有权限，升级后无需重建或重新初始化。请使用同一版本的 Go 主节点和静态文件，重建镜像后刷新浏览器。可在右上角账户菜单和「个人设置」核对角色，再按照 [管理员管理](../README.md#管理员管理) 分配独立账号。

- 账户表沿用 `accounts.admin`。值 `0` 表示客户，`1` 表示原有的全权账号（超级管理员），`2` 表示管理员。此字段是角色标识，不能按数值大小判断权限。客户端从 `/api/state` 返回的 `me.role` 读取 `customer`、`superadmin` 或 `admin`。
- 仅超级管理员可访问 `/api/staff` 和执行账户管理操作。服务器会检查会话、当前密码及目标身份，按事务串行处理成员变更。禁止对本人降级或停用，避免多人同时操作导致无人可管理。普通客户需单独建立后台账号，客户账本和密钥不随角色变更。
- 使用 `UI=1 sh tests/go/run.sh` 验证角色隔离、限权调用日志、售价更新、停启账号、旧会话失效与并发保护。回退至不识别普通管理员的版本前，应先停用新增的后台账号并检查会话。

## 增加转发副本

在同一项目的 `.env` 增加下行，Linux 和 macOS 使用冒号分隔，Windows 使用分号。

```dotenv
COMPOSE_FILE=compose.yaml:compose.scale.yaml
```

执行 `docker compose config --quiet`、`docker compose build relay` 和 `docker compose up -d --no-build --wait`。Caddy 将 `/v1/*` 分给主节点和副本，官网与 `/api/*` 仍走主节点。副本继承主服务的镜像和健康检查，使用 `RELAY_ONLY=1`。维持单个主节点，所有实例共享费率、上游、Redis、数据库及 `LIMIT_SCOPE`。更新配置后同时重建相关容器。

## 直接运行 Go

独立部署时向进程注入 `DATABASE_URL`、`REDIS_URL`、`PUBLIC_ORIGIN=https://实际域名` 以及业务配置，在项目根目录执行 `go run ./cmd/orbit`。程序不自动读取 `.env`。默认监听 127.0.0.1:3180，登录需要 HTTPS 代理和正确的 Host。只有全部上游使用自建 CA 时才设置 `UPSTREAM_CA_FILE`，该文件将替代系统根证书。

## 隔离测试

Go 单元测试需要 Go 1.26。容器测试需要 Docker Compose 和 OpenSSL，使用随机项目名和临时卷。集成测试还需要 Node.js 24、pnpm，使用本机临时 PostgreSQL、Redis 和模拟上游。

```sh
go mod verify
go test -race ./...
go vet ./...
sh tests/go/compose.sh
pnpm install --frozen-lockfile
sh tests/go/run.sh
SETUP_TEST=1 sh tests/go/run.sh
EMAIL_TEST=1 sh tests/go/run.sh
```

可加 `UI=1` 验证 Chrome 桌面及移动端页面，需要本机 Chrome 和可由 Node 加载的 Playwright。邮件测试使用独立构建标签和临时目录，生产构建不含测试投递器。运行 `GOLOAD=1 sh tests/go/run.sh` 可检查 5,000 个测试账户和 1,000 路并发，模拟结果不代表公网或官方上游容量。

## 运营中心

- **客户分组**支持新建、编辑、分配和解除分配。客户销售比例与所在分组取较低值，分组 RPM 和并发替代账户默认限制，同一客户的多把密钥共享配额。模型列表留空开放全部，填写后与密钥模型限制取交集。
- **渠道管理 → 路由规则**可以设置用户分组、同级权重和模型映射。分组留空对所有客户开放。模型映射留空按原名转发所有模型，填写后只允许列出的公开模型。每行格式为 `公开模型名 = 上游模型名`。数字较小的优先级先选，同级按权重随机选择，停用、冷却或超出预算的渠道跳过。
- **密钥池**由服务端注入。主渠道默认使用 `DEEPSEEK_API_KEY`，可用 `ORBIT_EXTRA_KEYS=ORBIT_KEY_TWO,ORBIT_KEY_THREE` 追加环境变量名。备用渠道沿用 `UPSTREAMS_JSON` 的 `keyEnv`，可以再提供 `keyEnvs` 字符串数组。各节点通过 Redis 轮询，后台只展示数量。健康状态、预算与冷却按渠道生效，余额查询使用第一把密钥。新增渠道和轮换上游密钥需要更新环境并重启节点。
- **配额**沿用全站 `MAX_CONCURRENCY` 与 `UPSTREAM_CONCURRENCY` 较小值，后者为 0 时仅使用全站限制。`UPSTREAM_RPM`、`UPSTREAM_TPM` 对同一作用域的所有渠道共享，每次外发按保守估算计入。多个官方账户暂未各自独立限流。
- **防止倒挂**默认逐项检查客户折后销售价和渠道调整后成本，任一项低于成本便跳过该渠道。若全部不合格则在发往上游前返回 503，整笔预占回滚。仅在明确授权全站补贴时设置 `ALLOW_BELOW_COST=1`。当前按缓存命中、普通输入、输出三项计费，长上下文阶梯和额外缓存写入费用仍需单独评估。
- **故障处理**仅在上游明确返回 401、402、429 且尚未下发内容时切换到其他符合条件的渠道。连接结果不明、上游 5xx、流缺少结束标记或缺少可信用量时，保留预占并进入待核账。超过 10 分钟的悬挂请求由主节点巡检。人工复核依据原始费率快照，结算成功后才返回 SSE 结束标记。

## 升级与备份

1. 记录原 Compose 项目名、卷名、镜像、数据库地址和待核账金额。安全保存 `.env`、`rates.json` 和 `AUTH_SECRET`。移除旧的 `COMPOSE_FILE` 设置，按需改用上文副本配置。保留既有 PostgreSQL 的用户名、密码和 `pgdata` 卷。使用外部数据库时按直接运行说明保留原连接，避免误连空库。
2. 旧 SQLite 部署须先在旧版本中离线完成迁移并核对账本。新版本保留旧卷的只读挂载，用于检测未迁移的账本，不再提供 SQLite 服务或迁移命令。
3. 先停止外部请求并排空在途调用。使用内置 PostgreSQL 时，在原项目中执行以下备份，将文件另存到受控位置，并在隔离数据库验证可恢复性。

   ```sh
   umask 077
   docker compose exec -T postgres pg_dump -U orbit -d orbit -Fc > "orbit-$(date +%Y%m%d-%H%M%S).dump"
   ```

4. 停止原服务并保持项目名不变。不要执行 `down -v`。先启动新主节点，再启动副本和入口。核对客户、密钥、余额、预占、价格和历史账单。用受控账户验证普通与流式调用后再恢复流量。
5. 回退前排空请求并备份最新账本。使用与现有数据库及认证策略兼容的 Go 镜像和同一认证密钥，避免旧备份覆盖新交易。

## 开发入口

| 子系统 | 文件 |
|---|---|
| 启动与安全检查 | `cmd/orbit/main.go`、`internal/orbit/server.go`、`config.go` |
| 两级权限及成员管理 | `internal/orbit/staff.go`、`public/staff.js`、`public/workspace.js` |
| 首次安装与管理员密码重置 | `internal/orbit/setup.go`、`public/setup.html`、`public/setup.js`、`public/setup.css` |
| PostgreSQL、钱包、预占和复核 | `db.go`、`schema.sql`、`wallet.go`、`ledger.go`、`billing.go` |
| 转发、限流、余额与巡检 | `relay.go`、`limits.go`、`maintenance.go` |
| 会话、门户和管理员 | `auth.go`、`views.go`、`admin.go`、`public/operations.js` |

公开目录参考价由 `node tests/go/catalog.mjs` 从原始公开目录提取到 `internal/orbit/reference.json`。更改目录后重新生成并执行集成测试。不要将采购费率放入这个文件。
