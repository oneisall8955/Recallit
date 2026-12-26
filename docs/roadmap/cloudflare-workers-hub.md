# 路线图评估：将 Recall Hub 部署到 Cloudflare Workers

> 状态：讨论记录 / 架构规划（暂不实施）
> 记录时间：2026-12-26

本文记录关于 **将 Recall（留痕 / 觅迹）的 Hub 服务端部署到 Cloudflare Workers（Serverless）** 的可行性分析，涵盖语言运行时、WebSocket 反向长连接、网络风控、动态定时任务、向量检索与监控指标等维度。

## 结论摘要

- **架构上完全可行**，而且 **单个 SQLite-backed Durable Object + WebSocket Hibernation API + DO Alarm + Cloudflare Access** 非常适合 Recall 这种「单人、有边缘长连接、支持网页动态修改定时策略」的私人 Hub。
- **但不能把现有 Node 产物 `server.mjs` 直接丢上 Workers**，需要抽离存储、调度与静态资源适配层（例如未来的 `apps/hub-cloudflare`）。
- **短期最实用的路线**：家里已有 NAS / 24h 开机电脑时，直接使用现有 Docker 镜像（`ghcr.io/oneisall8955/recallit:latest`）+ **Cloudflare Tunnel + Cloudflare Access** 即可零改造获得公网 HTTPS 与零信任访问保护。

## 目标架构示意（未来可选方案 B）

```mermaid
flowchart LR
  User["浏览器 / 手机"] --> Access["Cloudflare Access\n(邮箱 / GitHub 零信任鉴权)"]
  Access --> Worker["Cloudflare Worker\n(Hono API + Static Assets)"]
  Worker --> DO["SQLite Durable Object\n(单人数据库 + FTS5 + 单飞锁)"]
  DO --> Alarm["DO Alarm\n(动态每 X 分钟 / Cron 调度)"]
  Worker --> WF["Workflows / Queues\n(全量同步 / AI 批量丰富)"]
  Worker --> Vec["Vectorize + Workers AI\n(可选向量索引与 Embedding)"]
  Edge["家里 RecallEdge.exe / 浏览器扩展"] <-->|"wss://.../ws/edge\n(Hibernation API)"| DO
  Worker --> Ext["GitHub API / AI API\nGotify / 飞书 / 钉钉"]
```

## 1. 语言与运行时适配

| 模块 | 现有实现（Node 24） | Cloudflare Workers 适配 | 改造成本 |
| --- | --- | --- | --- |
| API 路由与校验 | Hono + Zod + `@recall/shared` | 原生支持 | 几乎为零 |
| 中文分词 / 解析器 | `Intl.Segmenter('zh-CN')` + V2EX/GitHub 解析 | 原生支持（标准 Web API） | 几乎为零 |
| AI 对话流式输出 | Fetch + SSE | 原生支持 | 几乎为零 |
| 数据库与全文检索 | `node:sqlite` (`DatabaseSync` + FTS5) | **SQLite-backed Durable Objects**（同样提供同步 SQLite API + FTS5）或 **D1**（异步 SQLite） | 中等（需抽象 Repository 适配层） |
| 静态资源托管 | `@hono/node-server` + `apps/web/dist` | **Workers Static Assets** | 低 |
| 代理模块 | `apps/server/src/net/proxy.ts`（HTTP/SOCKS5h） | **无需保留**（Workers 位于海外边缘节点，直连目标 API） | 直接移除 |

## 2. WebSocket（`/ws/edge`）与长连接

常见误区是认为 Serverless 无法维持反向长连接；Cloudflare 提供了 **Durable Objects + WebSocket Hibernation API**：

- 全局由一个 `HubGatewayDO` 持有 `RecallEdge.exe` 或浏览器扩展的长连接。
- 空闲期 DO 自动休眠（不消耗持续运行时长计费）；到点同步或用户点击「立即同步 V2EX」时唤醒 DO，直接向在线 Edge 下发 `sync_command`。
- 边缘节点掉线宽限期（`offlineGraceSeconds`）由 `setTimeout` 改为 **DO Alarm**，休眠期间也能准时触发掉线告警。

## 3. 网络环境、风控与安全

- **利好**：GitHub API、OpenAI / Gemini / OpenRouter 以及 Gotify / 飞书 / 钉钉均可从 Cloudflare 边缘节点直连，**彻底告别服务端代理配置**。
- **V2EX 风控（核心约束）**：Workers 出站 IP 属于 Cloudflare 机房段且带有 CF 特征，直接抓取 V2EX（本身也在 Cloudflare 后方）容易遇到 403 或人机质询。
  - **解法**：沿用现有 **Hub + Edge 分工**——云端 Worker Hub 负责存库、搜索、GitHub 同步、AI 追忆与告警；V2EX 100% 交给家里电脑的 `RecallEdge.exe` 或浏览器扩展通过 `wss://<domain>/ws/edge` 推送。
- **国内访问与公网鉴权**：
  - `*.workers.dev` 在国内易受干扰，建议绑定自定义域名。
  - 个人记忆库一旦暴露到公网，必须加鉴权。推荐直接在前面套一层 **Cloudflare Access（Zero Trust）**（免费额度支持 50 用户，邮箱验证码或 GitHub OAuth 登录，无需自建账号系统）。

## 4. 定时任务、长耗时任务与监控限制

- **动态「每 X 分钟 / Cron」调度**：
  - Workers 原生 Cron Triggers 只能静态写在配置文件里，无法在 Web UI 热更新。
  - **解法**：使用 **Durable Object Alarm**。用户保存设置后，用 `croner` 计算下一次执行时间（或 `Date.now() + intervalMinutes * 60_000`）并调用 `ctx.storage.setAlarm(nextMs)`，触发后再预约下一次，兼顾网页热改与空闲零计费。
- **全量同步 / AI 批处理超时与内存**：
  - 单次请求有 CPU 时间限制（Free 版 10ms，Paid 版 $5/月 可放宽）及 128MB 内存限制，全量抓取几百个 GitHub README 或批量向量化容易超限。
  - **解法**：拆分为 **Cloudflare Workflows**（支持分步持久执行与失败重试）或 **Queues** 分批消费；向量检索上量后，将内存 `Float32Array` 迁移到 **Cloudflare Vectorize**（可搭配 **Workers AI** 的 `bge-m3` 等 Embedding 模型）。
- **Prometheus `/metrics`**：
  - Serverless 实例随时销毁，内存计数器（如 `recall_http_requests_total`）会归零。
  - 建议仅保留由数据库实时查询得到的 Gauge 指标（记忆总量、在线节点、活跃告警），请求级统计交给 Cloudflare Logs / Workers Analytics Engine。

## 5. 三种部署方案对比

| 方案 | 架构 | 改造成本 | 费用参考 | 适用场景 |
| --- | --- | --- | --- | --- |
| **A. NAS / PC + Cloudflare Tunnel** | 现有 Docker / `RecallDesktop.exe` + `cloudflared` + Access | **零改造** | **免费** | **短期最推荐**：数据 100% 留在自己硬盘，手机外网安全访问 |
| **B. 纯 Workers 原生重构版** | Worker（Hono + Static Assets）+ 单个 SQLite DO + Vectorize + Workflows | **中等**（新增 `apps/hub-cloudflare` 适配层） | 免费或 **$5/月**（Workers Paid） | 零服务器运维、全球访问、便于他人一键部署 |
| **C. Cloudflare Containers** | 直接运行现有 `Dockerfile` | 极低 | 按容器运行时长计费 | 24h 常驻场景下性价比不如方案 A 或普通 VPS |
