<a name="top"></a>
<p align="center">
  <img src="public/mark.svg" width="76" height="76" alt="Orbit API 标志">
</p>
<h1 align="center">Orbit API</h1>
<p align="center"><strong>腾讯云 TokenHub 全系模型 · 预付费 API 网关 · 开发者门户 · 运营后台</strong></p>
<p align="center">
  <a href="docs/go-backend.md">Go 后端</a> ·
  <a href="#首页预览">首页预览</a> ·
  <a href="#本地预览">快速开始</a> ·
  <a href="#请求流程">请求流程</a> ·
  <a href="#从开户到调用">客户接入</a> ·
  <a href="#运营中心">运营指南</a> ·
  <a href="#正式环境">部署</a> ·
  <a href="#计费异常和恢复">异常与备份</a> ·
  <a href="#开发指南">参与开发</a>
</p>

Orbit API 面向按用量付费的签约客户。客户使用平台签发的密钥调用统一接口，网关用服务端保存的上游密钥转发请求，按客户约定的价格结算。模型广场收录腾讯云 TokenHub 全系 45 个模型（腾讯混元、DeepSeek、智谱 AI、月之暗面、MiniMax、小米 MiMo、阶跃星辰、通义千问），对外售价为官方目录价 5 折。运营人员可以按请求核对销售收入与采购成本。

> **Go 后端已可独立运行**。新主服务与转发副本使用 Go + PostgreSQL + Redis，兼容原有门户、会话、密钥和账本。运营中心增加客户分组、模型映射、权重分流和渠道密钥池。参阅 [Go 后端运行、测试和回退指南](docs/go-backend.md)。下文的 Node.js 命令和 SQLite 演示保留给旧版环境，普通 Compose 命令仍使用旧入口。

> [邮箱登录与腾讯云 SES 配置](docs/email-auth.md) 支持在隔离环境预览邮箱注册、重置密码和验证器登录。管理员默认使用密码登录，可自愿开启双重验证。

## 首页预览

<table>
  <tr>
    <th width="65%">桌面端 · 深色与浅色</th>
    <th width="35%">移动端</th>
  </tr>
  <tr>
    <td valign="middle">
      <a href="docs/screenshots/home-dark.jpg"><img src="docs/screenshots/home-dark.jpg" width="100%" alt="深色首页，蓝紫色星空背景与交互式 3D 机器人"></a><br>
      <a href="docs/screenshots/home-light.jpg"><img src="docs/screenshots/home-light.jpg" width="100%" alt="浅色首页，顶部导航、开始使用和查看文档入口"></a>
    </td>
    <td valign="middle">
      <a href="docs/screenshots/home-mobile.jpg"><img src="docs/screenshots/home-mobile.jpg" width="100%" alt="手机首页，折叠菜单与纵向排列的标题、按钮和机器人"></a>
    </td>
  </tr>
</table>

点击截图查看原图。[在本地运行](#本地预览)后，移动鼠标即可体验机器人跟随效果。

## 核心功能

| 🔑 客户接入 | 🔀 请求转发 | 📊 计费与对账 |
| --- | --- | --- |
| **独立密钥**<br>审核开户申请，按客户设置折扣，按密钥限制模型与累计消费。 | **多渠道调度**<br>按优先级和日预算选择上游，支持普通响应和流式输出。 | **预付费账本**<br>预占额度，按实际用量结算，按客户、模型或渠道核对毛利。 |

**适用范围**　Node.js 24.24 网关，可使用 PostgreSQL 与 Redis，兼容内置 SQLite。支持计量字段一致的 OpenAI Chat Completions 兼容上游。界面支持日间与夜间外观，沿用良策 AI 公司标志并提供官网入口。收款需线下核实，当前未集成在线收单、开票或多节点容灾。

## 本地预览

使用 Node.js 24.24 或更新的 24.x 版本。在仓库根目录启动演示，无需安装 npm 包、配置上游密钥或构建前端。

```sh
node server.mjs --demo
```

打开 [本地首页](http://127.0.0.1:3180)，进入[登录页](http://127.0.0.1:3180/login)，选择一条体验路径。

| 入口 | 建议先试 |
| --- | --- |
| 体验客户端 | 查看账户余额，创建测试密钥，在调试页发送一条消息，再查看调用日志。 |
| 体验管理端 | 打开运营中心，查看渠道状态，按客户或模型核对成本与收入。 |

> [!IMPORTANT]
> 演示模式仅监听本机，使用模拟响应和内存数据，重启后清空。请勿输入真实客户资料或密钥，也不要将演示端口反向代理到公网。

## 请求流程

客户应用只需配置平台地址和客户密钥。正式环境中，一次成功的对话请求按以下顺序处理。

```mermaid
sequenceDiagram
    autonumber
    participant C as 客户应用
    participant G as Orbit 网关
    participant D as PostgreSQL 或 SQLite 账本
    participant U as DeepSeek 或兼容上游
    C->>G: POST /v1/chat/completions + 客户密钥
    G->>D: 校验权限和限额，预占余额并选取渠道
    D-->>G: 请求编号与费率快照
    G->>U: 使用所选渠道的上游密钥发送请求
    alt 流式响应
        U-->>G: 分段返回内容与用量
        G-->>C: 逐段转发 SSE 事件
        G->>D: 按实际用量结算并释放差额
        G-->>C: 发送流结束标记
    else 普通响应
        U-->>G: 返回完整结果与用量
        G->>D: 按实际用量结算并释放差额
        G-->>C: 返回 JSON 结果
    end
```

- **密钥边界**　客户应用使用 `ORBIT_API_KEY`，网关主渠道使用 `DEEPSEEK_API_KEY`。客户请求内容会发送至所选上游，账本不保存提示词、回复或上游密钥。
- **异常处理**　上游明确拒绝且没有可用的重试渠道时，释放预占。超时或用量缺失等情况保留预占，详见[计费异常和恢复](#计费异常和恢复)。

## 门户与权限

| 使用者 | 页面 | 权限与用途 |
| --- | --- | --- |
| 访客 | `/` · `/models` · `/pricing` · `/docs` | 浏览模型、标准报价和开发文档，试算调用费用。企业折扣仅登录后可见。 |
| 开发者 | `/playground` | 使用本站签发的密钥调试 `/v1/chat/completions`。 |
| 客户 | `/console` | 查看本账户的余额、密钥和调用记录，按授权管理密钥。 |
| 管理员 | `/admin` · `/admin#customers` | 审核申请、管理渠道和价格、核对收款与采购成本。 |

客户工作台与运营后台复用界面组件，服务端按当前会话隔离数据和操作权限。公共页面不展示采购成本和运营账目。快捷登录仅在 `--demo` 模式开启。

### 模型广场与外观

- 模型广场列出腾讯云 TokenHub 全系 45 个模型，按厂商（8 家）、名称、ID 或特点搜索，可开启「热门推荐」只看运营推荐模型，并切换空闲 / 高峰时段查看对应五折价。提供两种排布并记住选择（保存在当前浏览器）：简洁排布（默认，参考项目同款三列卡片，只保留厂商标志、模型 ID、输入 / 输出价格与估算费用、调用示例入口）与详细展示（增加模型说明、缓存命中价、近 24 小时服务状态及在线调试、接入示例入口）。两种排布都同时展示五折价与划线官方目录价。筛选无结果时可一键清除，页面底部保留 OpenAI SDK 接入引导。
- 模型价格页（/pricing）逐行展示模型所属厂商的标志与厂商名（覆盖 8 家厂商），与模型广场卡片保持一致；模型广场、在线调试、开发文档和费用试算器中的模型下拉同样按厂商分组并显示对应标志。
- 门户与控制台首次访问默认使用夜间模式。点击导航栏太阳或月亮可切换日间或夜间模式，也可在页脚「外观偏好」中选择「跟随系统」。选择会保存在当前浏览器并同步到同站其他标签页。页眉与页脚展示良策 AI 公司标志，页脚提供良策官网（https://www.liangce.ai/）入口。首页「开始使用」按钮保持原位，鼠标悬停或键盘聚焦时通过内部箭头提供反馈。
- 门户与控制台的模型、厂商筛选、外观偏好及控制台筛选等下拉选择统一改为自定义下拉组件（public/select.js + public/select.css）：浮层菜单随日夜间主题配色，模型选择按厂商分组并展示厂商标志与模型 ID，选项较多时支持关键词过滤，并支持方向键、Enter、Esc、首字母检索与表单必填校验；原生 select 仍保留在表单内，提交与脚本读写不受影响。

### 两种开户方式

- **官网申请**　访客在 `/register` 提交申请，管理员在 `/admin#customers` 审批。获批后用原账户和密码登录 `/login`，初始余额为零，默认可自助管理密钥。未通过需重新申请。申请表不收集邮箱和电话，运营人员需通过已有业务渠道通知客户。上线前按业务需要增加防滥用、实名核验和隐私告知。
- **管理员邀请**　由管理员直接创建账户，默认仅管理员发钥。具体步骤见下节。

## 从开户到调用

已通过官网审核的客户可从第 2 步开始。

1. 管理员在「客户管理 → 新增客户」填写登录名称。通过安全渠道单独发给客户邀请链接，24 小时内有效，使用一次即失效。重发邀请会作废旧邀请，客户激活后重设密码并注销旧会话。暂停客户会注销控制台会话并阻止新请求。
2. 在「定价与权限」填写实际销售比例。80 表示按标准价的 80% 收费。默认由管理员发钥、调整和停用。只有完全授权客户管理其账户内所有密钥及所有模型时，才开启自助模式。
3. 确认线下款项到账，在客户行选择「入账」，使用唯一单号。退款先按实际流程办理，再登记扣减。此操作只修改平台账本，不会向银行发起收付款。单号会向客户展示，请勿填入敏感信息。
4. 点击该客户行的「发密钥」，选择模型、填写累计消费上限。上限不等同于充值。密钥仅在创建时展示一次。遗失时停用旧密钥并重发。客户与管理员均看不到已保存密钥的明文。
5. 在「开发文档」复制 Base URL 和命令，将客户密钥放入调用方的服务端环境变量 ORBIT_API_KEY。调用方只持有本站生成的 sk-orb- 密钥。
6. 在「调用日志」按请求编号、客户、密钥、日期或状态筛选，点击详情核对费用。CSV 导出上限为 5000 条，每次导出完整筛选范围，金额列为元，时间为北京时间。输入量包含缓存命中，输出量按上游 completion_tokens 计。

## 运营中心

本地演示可在登录页选择「体验管理端」，然后打开「运营中心」。演示渠道、账户及历史账单均为模拟数据。通过右上角账户菜单切换角色。

[渠道管理](#渠道管理) · [价格与风控](#定价与风控) · [成本对账](#成本对账) · [付款审核](#付款审核) · [兑换码](#线下收款后发码)

### 渠道管理

主渠道继续使用 DEEPSEEK_API_KEY 与 UPSTREAM_URL。额外渠道在服务端配置，管理端不接收地址或明文上游密钥。只添加已获授权且信任的接收方，每个启用渠道都可能收到客户请求内容。渠道应支持全部上架模型及相同的计量字段。示例配置如下。

```dotenv
ORBIT_KEY_BACKUP=请替换为备用渠道专属密钥
UPSTREAMS_JSON='[{"id":"backup","name":"备用","url":"https://api.deepseek.com/chat/completions","keyEnv":"ORBIT_KEY_BACKUP"}]'
```

- 可追加最多 15 个渠道。id 由小写字母开头，只用小写字母、数字、下划线和横线，最长 31 个字符，主渠道保留 primary。不要将原 id 分配给另一家供应商，历史账单和预算按 id 归属。新增渠道首次启动即启用，默认按配置顺序分配优先级。后台修改的名称、优先级、成本比例和预算持久保存在账本中。移除配置后不再参与转发。
- 数字小的渠道优先，同优先级轮流使用。成本比例乘以模型基础进价，100% 保持原价。按预估成本预占渠道日预算，预算不足则跳过该渠道。所有渠道不可用时返回 503，回滚客户预占。预算按北京时间请求开始日计算，后补的真实成本可导致已发生费用超过预算。
- 仅上游返回 401、402 或 429 且尚未向客户端发送内容时，才尝试下一个合格渠道。每个渠道至多一次，保留同一个请求编号。429 暂停 30 秒，401、402、403 暂停 5 分钟，连续 3 次结果不明暂停 60 秒。恢复后新请求可再次使用该渠道。403 不切换。详情可查看每次尝试的状态和耗时。参考 [DeepSeek 错误码](https://api-docs.deepseek.com/zh-cn/quick_start/error_codes/)。
- 正式进程启动及每 15 分钟同步已启用渠道的人民币余额，也可手动同步。DeepSeek 官方域名使用 [余额接口](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/)，其他备用渠道仅在提供同源 balancePath 时启用，例如 /user/balance。仅支持相同结构的 CNY 数据。失败保留上次结果并提示。余额只做预警，多个密钥可能共享同一余额，不应累加。提醒显示在工作台和运营中心，刷新页面可查看最新状态，无短信或邮件推送。

### 定价与风控

- 在「模型价格」调整标准售价及基础成本。后台覆盖保存至数据库，优先于启动文件，点「恢复文件价」可撤销。编辑渠道、价格或客户折扣时会提示单项倒挂风险，提示不阻止保存。一次请求在预占时固定客户价与基础进价，切换时使用所选渠道的成本比例。修改价格不会追溯调整历史订单。
- 「客户管理 → 定价与权限」设置日消费上限和可用余额提醒线，0 表示关闭。今日已结算消费与预占达到日限额的 90% 开始提示，超过上限拒绝新请求。全账户限频与单密钥限频同时执行，密钥有效期按北京时间当日结束。自助客户可调整自己的密钥，无法修改账户级日限额。

### 成本对账

- 「成本对账」统计今天、近 7 天或近 30 个自然日，可按客户、模型、渠道分组。消费收入按已结算调用计算，充值和退款单独列出。毛利为消费收入扣除每笔上游成本，未核对时取当时预估值。「调用日志」可筛选渠道及未核对明细。旧账本升级会自动增加字段，历史调用的渠道保留为未归属。升级前先备份。
- 根据供应商的请求编号和流水手动匹配。可在调用详情单笔填报，或在「录入实际成本」逐行粘贴 `本站请求编号,实际成本元,上游凭证号`。一次最多 40 条，每笔成本可保留 9 位小数。仅可录入一次，整批原子提交。不会调整客户余额。异常用量应先在调用日志核对。成本不能由余额变化准确推算，当前没有自动拉取供应商明细。
- 「操作记录」展示最近 100 条管理及相关账户操作。禁止在单号、渠道名、凭证或备注里放密钥、密码和对话内容。

### 付款审核

线下付款后，客户在「资金明细 → 提交付款单号」登记金额和付款单号。管理员在「资金明细 → 核实入账」核实付款人、单号、币种和金额，确认真实到账后再通过。可以拒绝，客户可查看结果。

> [!WARNING]
> 同一笔款只选择一种入账方式。已通过付款审核入账的款项，请勿在客户管理中重复登记或另发兑换码。

### 线下收款后发码

管理员在「资金明细 → 签发兑换码」选定客户，录入唯一收款单号、面额和 1 至 90 天有效期。完整码只显示一次，通过安全渠道发送。客户在「资金明细 → 兑换充值」粘贴，兑换成功才记入充值。未用且未过期的码可撤销，撤销或过期后可按原单号重发。当前最多同时保留 100 个有效待兑换码。

有效兑换码会占用付款单号，阻止同号直接入账和审批入账。已入账的单号无法再次发码。系统仅按单号防重复，仍需核对真实收款和付款人。兑换码不向微信、支付宝或银行发起收款。

## 正式环境

使用独立的 Linux 主机和独立子域名，指向服务器后开放 80、443。确认有权向客户分发该渠道，核对上游协议、可售模型、数据处理、内容治理与当地经营要求。站点不会替代这些环节。使用已授权的上游专用密钥，设置上游账户总消费保护并启用账单告警。

首次部署时在本目录运行，已有配置不要覆盖。

```sh
umask 077
cp -n .env.example .env
cp -n rates.example.json rates.json
chmod 600 .env
chmod 644 rates.json
```

### 环境变量

按 [.env.example](.env.example) 编辑本机 `.env`。不要把密钥发到聊天中或提交到版本库。

| 变量 | 填写说明 |
| --- | --- |
| `DOMAIN` | 仅填写域名，Compose 自动生成 HTTPS 站点地址。 |
| `DEEPSEEK_API_KEY` | 主渠道专用密钥，仅保存在网关服务端。 |
| `UPSTREAM_URL` | 完整的 HTTPS 对话接口地址，包含 `/chat/completions`。 |
| `ADMIN_PASSWORD` | 首次启动使用，12 至 128 位，建议用密码管理器随机生成。 |
| `RPM` · `CONCURRENCY` | 分别限制每客户每分钟请求数和同时在途请求数。 |

镜像内服务使用 uid 1000，需能读取 rates.json，建议使用专用主机并限制项目目录访问。

### 费率表

rates.example.json 为腾讯云 TokenHub 全系模型的示例费率，由 public/catalog.js 中的官方目录价（2026-12-24）按售价 5 折、基础成本 4 折（腾讯系渠道价）生成，可用 node rates.mjs --write 重新生成或 node rates.mjs 输出正式环境费率。清单、展示名与厂商说明以 catalog.js 为准；rates.json 中未收录的模型自动按通用文案展示。长上下文阶梯档（minimax-m3、qwen3.5-plus 超阈值部分）与 Kimi 缓存写入价未纳入网关计费，均按基础档计费与展示。正式运行使用 rates.json 和后台已保存的覆盖价格。先对照合同校正每个模型和时段的 price 标准售价、cost 估计进价，顺序均为 **缓存命中输入、未命中输入、输出**，单位元/百万 Tokens，最多三位小数。没有峰谷差异时，两段填写相同费率。下架的模型请删掉对应配置。仅适用于按这三项计量的文本接口。

北京时间周一至周五 09:00–12:00、14:00–18:00 使用 peak，其他时间使用 off。holidays 填写不计高峰的法定节假日，如 ["2027-01-01"]，每年按上游日历更新，空列表不排除工作日假期。客户单价按折扣取至 0.001 元，正价最低 0.001 元。单次请求在准入时保存费率快照，以十亿分之一元记账。活动赠金、支付手续费、税费和上游账单舍入差异不计入预估毛利。

价目参考 [腾讯云 TokenHub 在线推理价格](https://cloud.tencent.com/document/product/1823/130055) 与 [DeepSeek 价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)；上游协议参考 [DeepSeek 开放平台协议](https://cdn.deepseek.com/policies/zh-CN/deepseek-open-platform-terms-of-service.html)。

### PostgreSQL 与 Redis

新部署建议使用 [Compose 扩展配置](compose.infra.yaml)。在项目根目录的 `.env` 里设置以下三项。用 `openssl rand -hex 32` 分别生成两个密码，替换占位符。不要提交 `.env` 和备份。Compose 内部通过服务名连接，数据库与 Redis 均不映射宿主机端口。

```dotenv
COMPOSE_FILE=compose.yaml:compose.infra.yaml
POSTGRES_PASSWORD=替换为随机十六进制密码
REDIS_PASSWORD=替换为另一串随机十六进制密码
```

- **账本**　PostgreSQL 16 的 `pgdata` 卷保存账户、会话、密钥摘要、费率覆盖、预占、调用、渠道和资金流水。金额以十亿分之一元为单位，用 BIGINT 存储。对话转发使用异步连接池，按账户加锁预占，等待模型响应期间不占数据库连接。管理操作保留专用同步连接和会话锁，不支持事务级代理连接池。连接中断时先恢复数据库，再重启 relay，并核对未完成订单。
- **限流**　Redis 7 按来源 IP 和入口区分认证、控制台、网关的 60 秒计数，键名只包含前缀和摘要。计数跨网关重启保留，Redis 重启会清空。已配置的 Redis 不可用时拒绝业务请求，运行中返回 503，恢复连接后继续处理。余额、客户及密钥限额仍由账本控制。
- **可选配置**　已有外部服务时，无需设置 COMPOSE_FILE，可单独配置 `DATABASE_URL` 和 `REDIS_URL`。使用专用数据库和独立 Redis，外部连接请配置证书校验和加密。未配置时沿用 SQLite 与进程内限流。直接运行 Node 服务时先 `pnpm install --frozen-lockfile` 并通过进程环境传入变量。演示模式始终使用内存 SQLite 和本地限流。
- **成本隔离**　公开的模型目录只含模型资料与参考价。采购比例和费率生成逻辑在服务端 [rates.mjs](rates.mjs)，实际采购价只在服务端账本和授权管理员接口使用。请勿将仓库根目录作为网站静态目录。

#### 旧 SQLite 账本切换

新装空库直接进入「容器启动」。已有账本应先在旧配置下停写，确认无在途请求并按下方 SQLite 步骤完成核账和异地备份，再执行 `docker compose stop relay`。保留原项目名、目录和 ledger 卷。启用上述三项配置后执行：

```sh
docker compose config --services
docker compose build relay
docker compose up -d postgres redis
docker compose run --rm relay node migrate.mjs
docker compose run --rm relay node finance.mjs
```

先确认服务清单包含 postgres 和 redis。迁移只读访问 SQLite，仅允许写入空目标账本，按表核对行数、余额和密钥消费，失败回滚。未完成请求转为待核对。逐项核实后再启动网关，核对管理员、客户、密钥和历史账单后开放流量。若导入失败，请保持停写并排查原因，勿删除数据卷。未产生新写入前可撤销新配置恢复旧服务。切换后已有新交易时，不可直接切回旧卷。

#### PostgreSQL 核账与备份

```sh
docker compose exec -T relay node finance.mjs
umask 077
docker compose exec -T postgres pg_dump -U orbit -d orbit -Fc > "orbit-$(date +%Y%m%d-%H%M%S).dump"
```

核账检查业务流水，不替代物理完整性检查。确认导出命令成功，将备份加密异地保存。恢复演练使用独立空库和 `pg_restore --exit-on-error --single-transaction`，重新核账并核对快照时间以后的交易，再决定是否切换。Redis 不存财务数据。

### 并发配置与官方账户配额

| 变量 | 默认值 | 如何使用 |
| --- | --- | --- |
| `MAX_CONCURRENCY` | PostgreSQL 和 Redis 都启用时 1000，其他模式 120 | 同时处理的对话请求数，所有转发节点共用。登录、控制台和查询模型另有限制。 |
| `UPSTREAM_CONCURRENCY` | 0 | 填供应商为账户开通的并发数。正数时取它与平台上限的较小值。 |
| `UPSTREAM_RPM` / `UPSTREAM_TPM` | 0 | 依赖 Redis，按最近 60 秒内每次上游尝试分别统计。TPM 以请求字节数、消息开销与最大输出估算，可能比实际消耗高。 |
| `PG_POOL_SIZE` | 16 | 各进程异步连接池大小，另保留一条管理连接。数据库还需预留备份、核账和其他服务的连接数。 |
| `QUEUE_MS` | 0 | 默认满载立即返回 429。可选 1–3000 毫秒的短暂等待，每进程最多允许两倍并发上限的请求等候，不保证先后顺序。 |
| `LIMIT_SCOPE` | default | 同一集群的并发和上游分钟配额使用相同名称。IP 限流仍按入口和地址区分。 |

客户层的 `RPM` 和 `CONCURRENCY` 仍默认 60 和 6，跨密钥、跨节点生效。Redis 并发名额会在请求结束时释放，异常退出约 4 分钟后回收。Redis 重启会清空计数，维护前应先排空请求。配置 Redis 后若不可用，拒绝新的业务请求。

**官方渠道**　用服务端环境变量配置主密钥和已授权的备用密钥。当前所有渠道按同一个账户的总配额保守管理，增加密钥不会放宽该限制。0 表示平台不额外限制该项。按官方控制台的账户和模型配额设值，只上架已获授权且能返回完整用量的模型。单个官方接口不一定支持示例目录里的全部模型。实际调用仍受供应商限制。上游明确拒绝后的备用渠道重试会重新计入分钟配额。

**可选双网关**　完成主网关初始化后，将项目根目录 `.env` 里的 `COMPOSE_FILE` 设为 `compose.yaml:compose.infra.yaml:compose.scale.yaml`，再重建服务。保留一个管理主进程，第二个进程设置 `RELAY_ONLY=1`，仅开放模型请求和健康检查。Caddy 对 `/v1/*` 选择当前连接少的节点，控制台只走主进程。各节点必须使用同一数据库、Redis、价格文件、渠道和限流配置。改价从数据库读取，配置文件变化时需同时更新全部节点。数据库和 Redis 仍是单节点，不能保障故障时无中断。主进程每分钟把超过 10 分钟未结束的订单标为待核对，保留预占防止重复扣费。

**复现容量测试**　在仓库根目录运行以下命令，使用独立 Docker 项目和模拟 HTTP 上游。全程不读取业务密钥。单次生成 5000 个账户，按 120、200、300、500、800、1000、1200 路依次测试普通和流式请求，再由 1000 个客户端各连续调用 12 次。双进程测试在客户端分流，未经过公网或 Caddy。建议使用独立测试机。

```sh
mkdir -p data
NODES=1 sh tests/scale/run.sh >data/one.jsonl
node tests/scale/check.mjs data/one.jsonl
NODES=2 sh tests/scale/run.sh >data/two.jsonl
node tests/scale/check.mjs data/two.jsonl
```

### 容器启动

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=50 relay
```

Caddy 负责自动申请 HTTPS 证书并覆盖 X-Real-IP。后端没有映射公网端口。确认 https://你的域名/healthz 返回 ok 后，用 admin 和初始密码登录，修改密码，从 .env 删除 ADMIN_PASSWORD 并执行 docker compose up -d --force-recreate relay。管理员已有密码后该变量不再用于登录。如修改 rates.json 或上游配置，需要重新创建 relay。仅允许一个管理主进程，扩展转发节点见上方双网关说明。

首次正式使用先创建小额测试客户，分别验证流式与普通调用、缓存分项、峰谷价格、请求超限、停用与退款，逐笔和渠道实际账单比对后再开放。/healthz 仅反映网关及数据库可用，不代表模型或余额可用。生产需自行配置监控、管理端访问控制、异地备份、隐私告知、日志留存和客户支持。推荐先在隔离预发布域名完成负载和安全验收。

## 计费异常和恢复

- 发送上游前，按照请求字节数、消息及工具开销、max_tokens 预占客户余额和该密钥额度。默认 max_tokens 为 4096，最大 65536。预占属于保守估计，余额较小时可降低输出上限。不会保存提示词、回复或上游密钥到数据库。
- 通过 usage 获取输入、命中、输出后扣实费并释放差额。流式请求强制包含用量。下游断开时尽量继续读完上游结算。仅支持文本、function 工具和标准单行 SSE data 事件。供应商需返回缓存统计及完整 usage。超时、服务端异常或流已开始都不会自动重发。
- 上游明确拒绝时不扣费。超时、上游服务端错误、用量缺失、未完成的流或进程意外退出会保留预占。使用「调用日志 → 待核对 → 详情」结合请求时间和上游编号确认用量。无费用填 0，填写核对凭证，提交后不可重复结算。超过预占的异常费用需人工核实差额，不自动超扣。

### SQLite 账本检查与备份

下列命令仅用于 SQLite。PostgreSQL 请参阅[核账与备份](#postgresql-核账与备份)。SQLite 容器数据在 `ledger` 卷，不要删除卷。运行以下命令核查客户余额、密钥已用金额与流水汇总，并创建一致性备份。检查返回非零表示有差异、完整性错误或待核对订单。

```sh
docker compose exec -T relay node finance.mjs
docker compose exec -T relay node finance.mjs backup
```

备份命令输出 /app/data/snapshot-时间戳.sqlite 。使用 docker compose cp relay:/app/data/实际文件名 ./ 导出，按内部制度加密异地存放、定期清理和演练恢复。备份包含密码摘要及客户信息，应限制权限。恢复时停写并保留原卷，在全新隔离卷中将快照作为 /app/data/relay.sqlite，保证 uid 1000 可写。不要混用旧 WAL 文件。启动后复核待处理记录，重新核对快照时间之后的交易和密钥状态。

## 开发指南

| 修改目标 | 代码入口 |
| --- | --- |
| Go 服务与网关 | [cmd/orbit](cmd/orbit) · [网关](internal/orbit/relay.go) · [账本与路由](internal/orbit/ledger.go) · [后台](internal/orbit/admin.go) |
| Go 测试与容器 | [tests/go](tests/go) · [go.Dockerfile](go.Dockerfile) · [compose.go.yaml](compose.go.yaml) |
| 旧版服务启动、路由和请求转发 | [server.mjs](server.mjs) · [relay.mjs](relay.mjs) · [channels.mjs](channels.mjs) |
| 账本、核对与备份 | [store.mjs](store.mjs) · [finance.mjs](finance.mjs) |
| 门户、工作台和运营后台 | [portal.mjs](portal.mjs) · [console.mjs](console.mjs) · [operations.mjs](operations.mjs) · [public/](public/) |
| 费率与部署 | [rates.example.json](rates.example.json) · [rates.mjs](rates.mjs) · [public/catalog.js](public/catalog.js) · [compose.yaml](compose.yaml) · [Caddyfile](Caddyfile) |

### 运行测试

在仓库根目录运行服务端测试。测试仅使用本机回环端口，不接触付费上游。

```sh
node --test --test-timeout=12000 test.mjs
```

使用专用测试实例设置 `TEST_PG` 和 `TEST_REDIS` 连接地址后，运行相同命令可验证真实数据库、迁移和共享限流。测试创建并清理独立 PostgreSQL schema，Redis 测试键一分钟后自动过期。不要使用生产环境。

若本机另装了 Playwright 和 Google Chrome，可执行 `node tests/browser.cjs`，在隔离进程中完成两个不同账户的端到端测试。脚本使用临时目录保存截图。

### 素材

首页使用 [21st.dev Spline Scene](https://21st.dev/@serafimcloud/components/splite) 对应的[原始场景](https://prod.spline.design/kZDDjO5HuC9GJUM2/scene.splinecode)，通过 @splinetool/react-spline 和 @splinetool/runtime 的 WebGL 版本渲染。鼠标经过画布外的文案区时也会驱动场景自带的跟随行为。无需第三方 CDN，不使用静态机器人图片。浏览器需启用 WebGL 2。

- 公司标志 public/liangce.png 取自[公司官网](https://www.liangce.ai/)的透明原图，页眉与页脚通过 CSS 蒙版适配日间和夜间背景，站点图标保留原色。外观偏好由 public/theme.js 在首屏渲染前同步应用，避免明暗闪烁；下拉选择器由 public/select.js 自动增强原生 select，样式位于 public/select.css；厂商标志（腾讯混元、通义千问、Kimi、智谱、MiniMax、MiMo、阶跃星辰）来自 LobeHub Icons，DeepSeek 使用 public/whale.svg。
- 运行站点无需构建。组件源码在 hero/robot.jsx，已构建文件、场景和所需的 WebAssembly 模块在 public/ 内。若修改组件，在 hero 目录使用 pnpm install 和 pnpm run build 重新构建。
- 仅官网首页在系统箭头周围显示蓝紫色柔光，移动时带有轻微拖尾，停下后拖尾在约 0.7 秒内消失。触摸操作、减少动态效果或强制颜色模式下不显示。
- 浏览器测试覆盖光晕定位与淡化、按钮悬停、触屏菜单及 Spline 机器人转头方向。
- Orbit API 为暂定产品名。正式商用前请核实第三方场景的使用授权。线性图标来自 Lucide，模型标志来自 LobeHub Icons。来源和许可信息在 public/spline-LICENSE.txt、public/lucide-LICENSE.txt 和 public/lobe-LICENSE.txt。

[↑ 返回顶部](#top)
