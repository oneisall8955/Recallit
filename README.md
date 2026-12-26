# Recall · 留痕

**个人零碎记忆与痕迹引擎** —— 自托管、单进程 SQLite（Node 内置 `node:sqlite` + FTS5 + 向量混合检索）、可按年/月/日回溯的行为时间线、独立「同步记录」明细追溯、AI 追忆对话、内置服务端网络代理（`system` / `http` / `https` / `socks5` / `socks5h`），以及多形态边缘客户端（Windows 原生桌面版 GUI / 浏览器扩展 / CLI）。

## 核心特性

- **行为时间线（Timeline）**：支持 **年 / 12 月密度条 / 日历热力图单日与区间选择**、快捷时间预设（今天 / 近 7 天 / 近 30 天 / 本月 / 今年 / 全部），以及按平台（GitHub / V2EX / 随手记 / Agent 对话 / 微信）与动作（Star / 收藏 / 回复 / 感谢 / 笔记 / 对话）筛选。
- **同步记录（Sync History）**：独立的一级视图，按站点筛选每次同步批次，左侧展示精确时间、模式、状态与错误详情，右侧列出**该时刻新增/更新的每一条记忆明细**，点击直达详情抽屉。
- **混合快搜（Hybrid Search）**：中英文 `Intl.Segmenter` 分词 + SQLite FTS5 BM25 + 归一化向量余弦相似度 RRF 融合排序；支持 `混合检索` / `关键词` / `AI 语义` 切换，`Ctrl+K` / `Cmd+K` 全局直达。
- **AI 追忆（Recall Chat）**：流式 SSE 对话，自动调用检索与时间线工具，回答支持 GFM Markdown 并附带可点击溯源的引用记忆卡片。
- **服务端网络代理**：原生零依赖支持 **跟随系统代理**（自动识别环境变量与 Windows 注册表代理）、**自定义代理**（`http` / `https` / `socks5` / `socks5h` 远程 DNS，支持用户名/密码认证）与 **直连**；本地 `127.0.0.1` / `localhost` 自动绕过。
- **永久保留批注**：每条记忆支持独立的 Markdown 批注（`userNote`）与自定义标签，外部重同步不会覆盖你的个人批注。
- **开放事件接入 API**：通过 `POST /api/ingest/events` 接入任意平台（如 `agent_chat`、`wechat`），支持 `groupKey` 自动聚合多轮对话，并自动记入「同步记录」。

## 快速开始（Windows 本地）

环境要求：
- Node.js `>= 22.13.0`（推荐 Node 24 LTS）
- pnpm `9.x`

### 方式一：单端口日常使用（推荐，仅占 `3456`）

```powershell
# 1. 安装依赖（如未安装）
pnpm install

# 2. 构建前后端并单进程启动（仅占用 http://127.0.0.1:3456）
pnpm serve

# 若已构建过，后续直接启动即可：
pnpm start
```

### 方式二：开发热更新模式（双端口：`3456` + `5173`）

```powershell
# 同时启动后端 API (:3456) 与 Vite 前端热更新 (:5173，已代理 /api 与 /ws)
pnpm dev
```

可选：复制 `.env.example` 为 `.env` 自定义监听地址、端口或数据目录（默认仓库根目录 `DATA_DIR=./data`）。所有数据源凭据、网络代理与 AI 模型配置均可在 Web 界面 **「设置与同步」** 中直接保存并热重载。

## 网络代理设置

在 **「设置与同步 → 网络代理设置」** 中可统一配置服务端出站代理（作用于 GitHub、V2EX 与 AI 模型请求）：

- **跟随系统代理（默认）**：自动读取 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`；在 Windows 上未设置环境变量时自动读取系统代理设置。
- **自定义代理**：支持 `http`、`https`、`socks5`、`socks5h` 及可选账号密码认证。
  - **推荐 `socks5h`**：将目标域名交给代理端做远程 DNS 解析，避免本地 DNS 污染。
- **直连**：强制绕过系统与环境变量代理。
- **测试代理连通性**：实时展示 HTTP 状态码、耗时、实际生效代理地址或具体报错。

## 数据源配置指南

### 1. GitHub Stars
1. 前往 GitHub → Settings → Developer settings → Personal access tokens 生成 Token（读取 public stars 只需最小权限）。
2. 在 Web UI「设置与同步 → GitHub Stars」填入 Token、可选用户名与 Cron 表达式（如 `0 */6 * * *`）。
3. 勾选「同时抓取仓库 README」，点击「测试连接」后即可执行「增量同步」或「全量同步」。

### 2. V2EX 多方式授权（收藏 / 回复 / 感谢）
支持 **API v2 PAT** 与 **Web Cookie** 并存：
- **PAT**：在 `https://www.v2ex.com/settings/tokens` 生成，适合稳定读取基础 API。
- **Web Cookie（推荐）**：浏览器登录 V2EX（支持普通账号或 Solana 登录）→ 按 `F12` 打开 DevTools → `Network` → 刷新页面点击任意文档请求 → 复制请求头里的 `Cookie`（含 `A2=...` 或 `A2O=...`）。
- 勾选「抓取第 1 页回复」与「同步账户余额中的『发送谢意』点赞记录」，即可将你感谢过的回复正文及链接一并沉淀到时间线。

### 3. AI 模型配置
兼容任意 OpenAI 格式接口，内置 **OpenAI / DeepSeek / 硅基流动 SiliconFlow / Gemini OpenAI 兼容 / OpenRouter** 预设。
配置 `Base URL`、`API Key`、`Chat Model`、`Summary Model` 及可选 `Embedding Model`（如 `text-embedding-3-small` 或 `BAAI/bge-m3`）后：
- 未配置 Embedding 时自动优雅降级为 FTS5 关键词检索。
- 点击「批量生成 AI 摘要与向量」可回填历史记忆的摘要、标签与向量索引。

## 边缘客户端（三种形态任选）

当 Recall 部署在海外或无法直连 V2EX 的服务器上时，可任选一种边缘客户端代理抓取：

### A. Windows 原生桌面版 GUI 客户端（推荐）
零额外运行时、原生 WPF 窗口，内置系统托盘、开机自启、独立代理（`system` / `http` / `socks5` / `socks5h` + 认证）、V2EX 授权与彩色实时排查日志。

```powershell
# 编译生成 apps/edge-desktop/dist/RecallEdge.exe（使用 Windows 内置 .NET Framework 4.8 csc.exe）
pnpm build:desktop
```

双击 `apps/edge-desktop/dist/RecallEdge.exe` 即可打开配置、测试代理与实时查看同步日志。

### B. Chrome / Edge 浏览器扩展（免 Cookie / 免 Cloudflare）
直接复用浏览器已登录的 V2EX 会话，并支持「一键留痕当前网页」：
1. 打开 `edge://extensions` 或 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载解压缩的扩展」，选择目录 `apps/edge-extension`。
3. 点击扩展图标填入 Hub 地址（如 `http://127.0.0.1:3456`）与 Edge Auth Token。

### C. 命令行 CLI（适合 Linux / NAS 守护运行）

```powershell
# Windows PowerShell（前往 Web UI「设置与同步 → 边缘客户端」可一键复制）
$env:RECALL_HUB_URL="ws://127.0.0.1:3456/ws/edge"
$env:RECALL_EDGE_TOKEN="<YOUR_EDGE_TOKEN>"
$env:V2EX_USERNAME="your_username"
$env:V2EX_COOKIE='A2="..."'   # 或设置 V2EX_PAT
pnpm edge
```

Linux / NAS：

```bash
RECALL_HUB_URL="ws://<HUB_HOST>:3456/ws/edge" \
RECALL_EDGE_TOKEN="<YOUR_EDGE_TOKEN>" \
V2EX_USERNAME="your_username" \
V2EX_COOKIE='A2="..."' \
node apps/server/dist/edge/agent.js
```

## 开放事件接入 API（Agent 对话 / 微信等）

向 `POST /api/ingest/events` 提交事件数组（单批 1–200 条）。若提供 `groupKey` 而未提供 `externalId`，服务端会按 `(platform, groupKey)` 自动聚合更新，避免多轮对话刷屏时间线；同时自动写入「同步记录」。

```bash
curl -X POST http://127.0.0.1:3456/api/ingest/events \
  -H "Content-Type: application/json" \
  -d '{
    "events": [
      {
        "platform": "agent_chat",
        "action": "chatted",
        "groupKey": "claude-code-2026-12-26",
        "counterpart": "Claude Code",
        "title": "排查 Recall 混合检索 FTS5 标点转义",
        "content": "讨论了 C++、rust-proxy 等包含特殊符号的查询安全转义方案...",
        "myTrace": "要求使用 Intl.Segmenter 分词并进行 FTS5 phrase 安全转义",
        "tags": ["sqlite", "fts5", "search"]
      }
    ]
  }'
```

## 事件告警与监控指标（Prometheus）

Recall 内置轻量级 **事件告警中心（`#alerts`）** 与标准 **Prometheus `/metrics`** 端点：

- **自动监控场景**：边缘节点掉线（支持宽限时间与重连自动恢复）、Edge 授权失效/Cloudflare 拦截、GitHub/V2EX 同步失败与 AI 批处理失败（含同类告警冷却去重）。
- **外部通知通道**：支持 **Gotify**、**飞书机器人**（可选加签）、**钉钉机器人**（可选加签），以及 **自定义 HTTP GET / POST Webhook**（支持动态 Query 参数、Headers 与 JSON Body）。
- **模板占位符（`${placeholder}`）**：`${title}`、`${eventName}`、`${detail}`、`${severity}`、`${source}`、`${nodeName}`、`${localTime}`、`${timestamp}`、`${alertId}`。JSON Body 中自动安全转义引号与换行；GET URL 中自动 URL 编码。
- **Prometheus 抓取**：访问 `http://127.0.0.1:3456/metrics` 获取 `text/plain; version=0.0.4` 指标（含 `recall_memories_total`、`recall_edge_node_online`、`recall_sync_runs_total`、`recall_alerts_open_total`、`recall_http_requests_total` 等）。

```yaml
scrape_configs:
  - job_name: 'recall'
    scrape_interval: 30s
    metrics_path: /metrics
    static_configs:
      - targets: ['127.0.0.1:3456']
```

## Docker Compose 部署

```bash
docker compose up -d --build
```

默认监听 `3456` 端口，数据持久化挂载在 `./data:/data`，内置 `/api/health` 健康检查。

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm serve` | **推荐日常启动**：构建全部包并单进程启动（仅占 `:3456`） |
| `pnpm start` | 直接启动已构建的单进程服务（仅占 `:3456`） |
| `pnpm dev` | 开发热更新：并行启动后端（`:3456`）与 Vite 前端（`:5173`） |
| `pnpm build:desktop` | 编译 Windows 原生桌面客户端 `apps/edge-desktop/dist/RecallEdge.exe` |
| `pnpm edge` / `pnpm dev:edge` | 启动 CLI 版边缘客户端 |
| `pnpm typecheck` | 全仓库 TypeScript 类型检查 |
| `pnpm test` | 运行后端 Vitest 单元测试 |
| `pnpm build` | 依次构建 `@recall/shared`、`@recall/web`、`@recall/server` |

## 快捷键

- `Ctrl + K` / `Cmd + K`：跳转并聚焦快搜输入框
- `Alt + N`：打开全局「随手记」弹窗
- `Ctrl + Enter`：快速提交随手记
- `Esc`：关闭详情抽屉或弹窗
