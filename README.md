# Recall · 留痕（觅迹）

[![CI](https://github.com/oneisall8955/Recallit/actions/workflows/ci.yml/badge.svg)](https://github.com/oneisall8955/Recallit/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/oneisall8955/Recallit?display_name=tag)](https://github.com/oneisall8955/Recallit/releases)
[![GHCR](https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](https://github.com/oneisall8955/Recallit/pkgs/container/recallit)
[![Node](https://img.shields.io/badge/Node.js-24%20%28node%3Asqlite%29-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

**个人零碎记忆与痕迹引擎** —— 自托管、单进程 SQLite（Node 24 内置 `node:sqlite` + FTS5 + 向量 RRF 混合检索），将你散落在 **GitHub Stars（含 README）**、**V2EX（收藏 / 回复 / 发送谢意）**、**GFM Markdown 随手记** 以及 **Agent 对话 / 微信**（通过开放事件 API）中的零碎痕迹统一沉淀为可按年/月/日回溯、可语义检索、可 AI 追忆对话的个人时间线。

## 架构总览

```mermaid
flowchart LR
  subgraph Clients["采集与客户端（4 种形态）"]
    D["RecallDesktop.exe<br/>Windows 一体版 (Hub+Edge)"]
    E["RecallEdge.exe<br/>Windows 独立边缘端"]
    X["Chrome / Edge 扩展<br/>apps/edge-extension"]
    C["CLI Edge Agent<br/>Linux / NAS"]
  end

  subgraph Hub["Recall Hub (Node 24 + Hono + :3456)"]
    DB["SQLite (node:sqlite)<br/>FTS5 + 向量索引 + 幂等合并"]
    SYNC["SyncCoordinator<br/>单飞 / 排队 / 中断 / 历史"]
    AI["AI 追忆 (SSE)<br/>多轮工具调用 + DSML 过滤"]
    ALERT["事件告警中心<br/>冷却去重 + /metrics"]
  end

  subgraph External["数据源与外部通知"]
    GH["GitHub Stars API"]
    V2["V2EX (PAT / Cookie / 2FA)"]
    LLM["Chat / Embedding 供应商<br/>(支持分离配置与 Ollama)"]
    WH["Gotify / 飞书 / 钉钉<br/>自定义 HTTP GET/POST"]
  end

  E -- "WebSocket /ws/edge" --> SYNC
  X -- "WS 或 /api/ingest/events" --> SYNC
  C -- "WebSocket /ws/edge" --> SYNC
  D -- "内嵌托管 (Job Object)" --> Hub

  SYNC --> GH
  SYNC --> V2
  SYNC --> DB
  AI --> DB
  AI --> LLM
  ALERT --> WH
```

## 核心特性

- **首页 2D & 3D 贡献热力图**：GitHub 风格 53 周 × 7 天交互式热力图，内置 **2D 圆角网格** 与 **纯 SVG 3D 等距天际线** 一键切换、**4 套配色**（绿色 · GitHub / 蓝色 · 海洋 / 琥珀 · 留痕 / 紫罗兰）、悬停分平台统计、点击单日聚焦 **`当日明细`**。
- **行为时间线（Timeline）**：支持 **年 / 12 月密度条 / 日历热力图单日与区间选择**、快捷时间预设（今天 / 近 7 天 / 近 30 天 / 本月 / 今年 / 全部），以及按平台与动作多维筛选。
- **独立随手记（`#notes`）**：按日期归档的 GFM Markdown 笔记列表，支持新建/编辑实时 Markdown 预览、关键词与 `#标签` 筛选、详情抽屉内编辑与删除；时间线与搜索结果均原生渲染 Markdown。
- **混合快搜（Hybrid Search）**：中英文 `Intl.Segmenter` 分词 + SQLite FTS5 BM25 + 归一化向量余弦相似度 RRF 融合排序 + 多词覆盖加权；`Ctrl+K` / `Cmd+K` 全局直达。
- **AI 追忆对话（Recall Chat）**：流式 SSE 对话，支持跨轮次会话上下文延续、多轮工具调用（`search_memories` / `get_timeline_events` / `get_memory_detail`）、引用卡片溯源与 `<｜DSML｜...>` 标记自动恢复/剥离。
- **多端幂等防重与同步明细（`#history`）**：Browser Extension / `RecallEdge.exe` / Hub 同源写入自动单调合并（不覆盖 `userNote`、不降级 README 与 V2EX `replyAnchor`）；支持单飞/排队/随时停止，按站点与批次查看每一次新增/更新明细。
- **事件告警中心（`#alerts`）与 Prometheus `/metrics`**：监控已知边缘节点掉线（可配宽限时间与重连自动恢复）、授权失效、同步与 AI 报错；支持 Gotify / 飞书 / 钉钉 / 自定义 HTTP `GET`/`POST` Webhook 与 `${placeholder}` 模板安全转义。
- **分离式 AI 与服务端网络代理**：Chat/Summary 与 Embedding 可独立配置不同供应商（含本地免密 Ollama）；出站代理支持 `system`（含 Windows 系统代理）/ `http` / `https` / `socks5` / `socks5h`（远程 DNS），本地与局域网自动绕过。

---

## 三种开箱即用部署方案

### 方案一：Windows 桌面一体版（免装环境首选）

内嵌 Hub（`node.exe` + 单文件 `server.mjs` + 前端 `web`）与 Edge 代理于一体，零配置开箱即用：

1. 前往 [GitHub Releases](https://github.com/oneisall8955/Recallit/releases) 下载 `Recallit-Hub-Edge-AllInOne-Windows-x64.zip` 并解压。
2. 双击运行 **`RecallDesktop.exe`**。
3. 首次启动自动生成配对 `EDGE_AUTH_TOKEN`、拉起本地 Hub（默认 `http://127.0.0.1:3456`）并自动连接内嵌 Edge 节点。

特性亮点：
- **系统托盘常驻**：支持开机自启、一键打开 Web 界面、重启本地 Hub 与立即同步 V2EX。
- **干净退出**：通过 Win32 Job Object 托管子进程 `node.exe`，关闭或异常退出时自动回收，无孤儿进程。
- **局域网共享**：在「本地 Hub 服务」标签页可勾选允许局域网访问（监听 `0.0.0.0`）或自定义数据目录。
- **便携模式**：在 `RecallDesktop.exe` 同级目录创建 `portable.flag`（或 `data/` 目录）即可将数据存储在软件目录内。

---

### 方案二：Linux 服务器 / NAS Docker 部署 + 独立边缘端

使用 GitHub Container Registry 官方多架构镜像（`linux/amd64` + `linux/arm64`）：

```bash
docker run -d \
  --name recall \
  --restart unless-stopped \
  -p 3456:3456 \
  -e NODE_ENV=production \
  -e DATA_DIR=/data \
  -e EDGE_AUTH_TOKEN=your-strong-edge-token \
  -v ./data:/data \
  ghcr.io/oneisall8955/recallit:latest
```

或使用仓库内置的 `docker-compose.yml`：

```bash
docker compose up -d
```

> 如需本地构建镜像，可在 `docker-compose.yml` 中取消 `# build: .` 注释并执行 `docker compose up -d --build`。

当服务器无法直连 V2EX 或需要复用本地网络环境时，任选以下独立边缘客户端连接 Hub：

| 客户端形态 | 获取/启动方式 | 适用场景 |
| --- | --- | --- |
| **Windows 独立边缘版 GUI** | 下载 `RecallEdge-Windows-x64.exe` 或 `Recallit-Edge-Windows-x64.zip` | 家里/办公 Windows 电脑，含账号密码+验证码+2FA 登录、cURL 导入、独立代理、托盘与彩色日志 |
| **Chrome / Edge 扩展** | `edge://extensions` 开启开发者模式 → 加载 `apps/edge-extension` | 免复制 Cookie、免过 Cloudflare，支持「一键留痕当前网页」 |
| **命令行 CLI** | `RECALL_HUB_URL=ws://<HUB>:3456/ws/edge RECALL_EDGE_TOKEN=... pnpm edge` | Linux / NAS 无桌面长期守护运行 |

---

### 方案三：源码本地构建与开发

环境要求：Node.js `>= 22.13.0`（推荐 Node 24 LTS）、pnpm `9.15.3`。

```powershell
# 安装依赖
pnpm install

# 日常单端口启动（构建前后端并仅占用 http://127.0.0.1:3456）
pnpm serve

# 开发热更新模式（后端 :3456 + Vite 前端 :5173，已代理 /api 与 /ws）
pnpm dev

# 单独将服务端打包为单文件 ESM (apps/server/dist-bundle/server.mjs)
pnpm bundle:server

# 编译 Windows 双版本桌面端 (RecallEdge.exe + RecallDesktop.exe)
pnpm build:desktop

# 一键打包 Windows 发布产物与 SHA256SUMS.txt 到 release/
pnpm pack:windows
```

可选：复制 `.env.example` 为 `.env` 自定义 `HOST`、`PORT`、`DATA_DIR` 或初始 `EDGE_AUTH_TOKEN`。

---

## 配置指南

### 1. GitHub Stars
在「设置与同步 → GitHub」填入 Personal Access Token、可选用户名与 Cron 表达式（如 `0 */6 * * *`）。勾选「同时抓取仓库 README」可大幅提升检索命中率（重同步时自动保留已有 README，避免无意义覆盖）。

### 2. V2EX 多方式授权（收藏 / 回复 / 发送谢意）
支持 **API v2 PAT** 与 **Web Cookie（`A2` / `A2O`）** 并存：
- **`RecallEdge.exe` / `RecallDesktop.exe`**：内置账号密码直连登录（含图形验证码与 2FA）、浏览器登录快捷导入（支持 cURL / Header / Cookie 智能提取，兼容 Google / Solana / Passkey 登录）以及手动编辑。
- **Web 界面**：点击「检测 V2EX 授权状态」可独立查看 `Web 会话 (Cookie)` 与 `API v2 (PAT)` 双通道状态。

### 3. AI 与向量（支持供应商分离）
在「设置与同步 → AI 与向量」中选择 **「与 Chat 模型一致」** 或 **「单独配置向量供应商」**：
- Chat 预设：OpenAI、DeepSeek、硅基流动 SiliconFlow、Gemini（兼容）、OpenRouter。
- 独立 Embedding 预设：硅基流动 `BAAI/bge-m3`、OpenAI `text-embedding-3-small`、Jina AI `jina-embeddings-v3`、**Ollama 本地 `bge-m3`（`http://127.0.0.1:11434/v1`，免 API Key）**。

### 4. 网络代理
在「设置与同步 → 网络代理」中可选择 **跟随系统代理**（自动检测环境变量与 Windows 注册表代理）、**自定义代理**（`http` / `https` / `socks5` / `socks5h` 及账号密码）或 **直连**。推荐使用 `socks5h` 进行远程 DNS 解析，避免本地 DNS 污染。`127.0.0.1`、`localhost` 及常见内网段自动绕过代理。

### 5. 开放事件接入 API（Agent 对话 / 微信等）

向 `POST /api/ingest/events` 提交事件数组（1–200 条）。提供 `groupKey`（而不传 `externalId`）时，服务端会按 `(platform, groupKey)` 自动聚合更新，避免多轮对话刷屏时间线：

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

### 6. 事件告警与 Prometheus `/metrics`

- 在 **`事件告警`（`#alerts`）** 中管理已知边缘节点离线监控、告警事件与外部通知通道（Gotify / 飞书 / 钉钉 / 自定义 HTTP `GET` 或 `POST`）。
- 支持模板占位符：`${title}`、`${eventName}`、`${detail}`、`${severity}`、`${source}`、`${nodeName}`、`${localTime}`、`${timestamp}`、`${alertId}`（JSON Body 自动安全转义，GET URL 自动 URL 编码）。
- Prometheus 抓取配置（访问 `http://127.0.0.1:3456/metrics` 获取标准 `0.0.4` 指标）：

```yaml
scrape_configs:
  - job_name: 'recall'
    scrape_interval: 30s
    metrics_path: /metrics
    static_configs:
      - targets: ['127.0.0.1:3456']
```

---

## CI/CD 与发版流程

仓库采用主流的 **PR 校验 → `main` Nightly → `release` 正式发版** 三段式 GitHub Actions 工作流（仅使用内置 `GITHUB_TOKEN`，无需额外 Secrets）：

1. **`.github/workflows/ci.yml`**（向 `main` / `release` 提交 PR 时触发）：
   - `verify-linux`：运行 `pnpm install --frozen-lockfile` → `pnpm typecheck` → `pnpm test` → `pnpm build` → `pnpm bundle:server`。
   - `verify-windows-desktop`：编译验证 `RecallEdge.exe` 与 `RecallDesktop.exe`。
2. **`.github/workflows/nightly.yml`**（合并或推送到 `main` 分支时自动触发）：
   - 构建并推送多架构预览镜像至 `ghcr.io/oneisall8955/recallit:nightly`（同时保留 `:nightly-<date>-<sha>`）。
   - 执行 `scripts/pack-windows.ps1` 构建并冒烟测试两款 Windows 桌面预览包。
   - 滚动更新 `nightly` GitHub **Pre-release**（不影响正式版 `:latest`）。
3. **`.github/workflows/release.yml`**（合并或推送到 `release` 分支、推送 `v*` 标签或手动 `workflow_dispatch` 时触发）：
   - 自动读取 `package.json` 的 `version`（如 `0.1.0` → `v0.1.0`），也支持通过标签或手动参数覆盖。
   - 推送多架构正式镜像至 `ghcr.io/oneisall8955/recallit`（`:v0.1.0`、`:0.1.0`、`:0.1`、`:latest`、`:sha-<short>`）。
   - 自动创建正式 GitHub Release 并附带 `Recallit-Hub-Edge-AllInOne-Windows-x64.zip`、`Recallit-Edge-Windows-x64.zip`、`RecallEdge-Windows-x64.exe` 与 `SHA256SUMS.txt`。

```bash
# 日常合并到 main 会自动构建 Nightly；发布正式版只需更新 package.json 版本后合并到 release 分支：
git checkout release
git merge main
git push origin release
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm serve` | 构建全部包并单进程启动（仅占 `:3456`） |
| `pnpm start` | 启动已构建的单进程服务（仅占 `:3456`） |
| `pnpm dev` | 并行启动后端（`:3456`）与 Vite 前端热更新（`:5173`） |
| `pnpm bundle:server` | 使用 `esbuild` 打包单文件 ESM `apps/server/dist-bundle/server.mjs` |
| `pnpm build:desktop` | 编译 `RecallEdge.exe` 与 `RecallDesktop.exe` |
| `pnpm pack:windows` | 打包并冒烟测试 Windows 发行包与 `SHA256SUMS.txt` |
| `pnpm edge` / `pnpm dev:edge` | 启动 CLI 版边缘客户端 |
| `pnpm typecheck` | 全仓库 TypeScript 类型检查 |
| `pnpm test` | 运行后端 Vitest 单元测试 |
| `pnpm build` | 依次构建 `@recall/shared`、`@recall/web`、`@recall/server` |

## 快捷键

- `Ctrl + K` / `Cmd + K`：跳转并聚焦快搜输入框
- `Alt + N`：打开全局「随手记」弹窗（支持 Markdown 实时预览）
- `Ctrl + Enter`：快速提交随手记
- `Esc`：关闭详情抽屉或弹窗
