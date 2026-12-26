# AGENT.md — Engineering Guide for Recall (`Recallit`)

This document describes the architecture, commands, and non-negotiable invariants for AI coding agents working in `d:\Workspace\Recallit`.

For user-facing setup and deployment guides, see [README.md](README.md).

## 1. Tech Stack & Monorepo Layout

- **Runtime**: Node.js `>= 22.13.0` (Node 24 LTS recommended; uses built-in `node:sqlite` `DatabaseSync` + FTS5 + `Intl.Segmenter`)
- **Package manager**: `pnpm@9.15.3` (workspace monorepo)
- **Backend (`@recall/server`)**: Hono, `@hono/node-server`, `@hono/node-ws`, `croner`, `zod`, `vitest`, `esbuild` (ESM bundle -> `apps/server/dist-bundle/server.mjs`)
- **Frontend (`@recall/web`)**: React 19, Vite 6, Tailwind CSS v4, `lucide-react`, `react-markdown`, `remark-gfm`
- **Shared (`@recall/shared`)**: TypeScript types & Zod schemas consumed by both server and web
- **Windows Desktop (`apps/edge-desktop/`)**: Native `.NET Framework 4.8` WPF compiled directly via `csc.exe` (**strict C# 5 syntax**):
  - `RecallEdge.exe` — standalone Edge client
  - `RecallDesktop.exe` — unified codebase compiled with `/define:EMBEDDED_HUB` + `EmbeddedHubManager.cs`
- **Browser Extension (`apps/edge-extension/`)**: Zero-build Chrome/Edge Manifest V3 extension

```text
packages/shared/src/index.ts         # Shared types, Zod schemas, EdgeMessage union
apps/server/src/
  app.ts                             # Hono app factory createApp(db, options) + all /api/* & /metrics routes
  index.ts                           # HTTP + /ws/edge WebSocket server entrypoint
  config.ts                          # import.meta.url path resolution (monorepo vs bundled hub/)
  db/index.ts                        # Schema migrations, V2EX date backfill, dedupe migration
  db/repository.ts                   # Canonical idempotent upsertMemory, queryTimeline, alerts, edge nodes
  search/tokenizer.ts                # Bilingual Intl.Segmenter + FTS5 safe escaping
  search/hybrid.ts                   # FTS5 BM25 + normalized Float32Array cosine + RRF + coverage boost
  ai/client.ts                       # OpenAI-compatible client, resolveEmbeddingConfig, DSML helpers
  ai/enricher.ts                     # Background summary/tag/embedding batch processor
  ai/chat.ts                         # Multi-turn SSE Recall Chat with tools + DSML recovery
  connectors/github.ts               # GitHub Stars incremental/full sync + README preservation
  connectors/v2exAuth.ts             # Cookie/PAT builders, Cloudflare detection, SIWS helpers
  connectors/v2exParser.ts           # HTML parsers, Chinese/relative date parsing, reply anchors
  connectors/v2ex.ts                 # Direct & Edge-delegated V2EX sync
  net/proxy.ts                       # Zero-dep HTTP/HTTPS/SOCKS5/SOCKS5h proxy fetch + Windows registry read
  sync/coordinator.ts                # Single-flight, 1-slot queue, AbortController stop, pendingEdgeV2exSync
  edge/gateway.ts                    # /ws/edge registry, heartbeat_ack, offline grace timer, edge_alert
  edge/agent.ts                      # CLI Edge Agent (Node 24 built-in WebSocket)
  alerts/notifier.ts                 # Gotify / Feishu / DingTalk / Custom GET+POST ${placeholder} senders
  metrics/prometheus.ts              # Prometheus 0.0.4 text exporter
apps/server/scripts/bundle.mjs       # esbuild single-file ESM server bundler
apps/server/test/*.test.ts           # Vitest suite (in-memory DatabaseSync)
apps/web/src/
  App.tsx                            # Shell, hash routing (#timeline/#notes/#search/#chat/#history/#alerts/#settings)
  lib/api.ts                         # Typed REST + SSE client
  lib/meta.ts                        # Platform/action visual metadata & zh-CN date helpers
  components/ActivityHeatmapCard.tsx # Pure SVG 2D & 3D isometric contribution heatmap (4 palettes)
  components/TimelineView.tsx        # Hero timeline + heatmap + date navigator + quick note
  components/TimelineDateNavigator.tsx
  components/NotesView.tsx           # Dedicated GFM Markdown Quick Notes CRUD view
  components/SearchView.tsx          # Hybrid/lexical/semantic search view
  components/ChatView.tsx            # SSE AI Recall Chat + session continuity
  components/SyncHistoryView.tsx     # Master-detail sync runs & itemized entries + live polling
  components/AlertsView.tsx          # Incident feed, known nodes, /metrics card, webhook channel modals
  components/SettingsView.tsx        # 6-tab modular settings (GitHub/V2EX/AI/Proxy/Edge/Data)
  components/MemoryDetailDrawer.tsx  # Slide-over detail + editable userNote + quick note edit mode
  components/QuickNoteModal.tsx      # Global Alt+N modal with Markdown preview
  components/MarkdownRenderer.tsx    # GFM renderer + defense-in-depth DSML stripping
apps/edge-desktop/
  RecallEdge.cs                      # Unified WPF Edge client (+ #if EMBEDDED_HUB shell)
  EmbeddedHubManager.cs              # Win32 Job Object Node.js child supervisor
  generate-icon.ps1 / RecallEdge.ico # Multi-res ARGB brand icon
  build.ps1                          # Dual-target csc.exe compiler script
scripts/pack-windows.ps1             # Release packager + smoke test + SHA256SUMS.txt
.github/workflows/ci.yml             # PR CI checks (Linux + Windows desktop build)
.github/workflows/nightly.yml        # main branch -> rolling Nightly GHCR (:nightly) & Pre-release
.github/workflows/release.yml        # release branch / v* tag -> GHCR (:latest) & formal Release
```

## 2. Common Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Dev mode (`@recall/server` on `:3456` + `@recall/web` Vite HMR on `:5173`) |
| `pnpm serve` | Build all packages and run single-port server (`:3456`) |
| `pnpm build` | Build `@recall/shared`, `@recall/web`, and `@recall/server` |
| `pnpm bundle:server` | Bundle server into single ESM `apps/server/dist-bundle/server.mjs` |
| `pnpm typecheck` | TypeScript check across all workspace packages |
| `pnpm test` | Run Vitest unit & integration tests (uses `:memory:` SQLite) |
| `pnpm build:desktop` | Compile `RecallEdge.exe` and `RecallDesktop.exe` via `.NET 4.8` `csc.exe` |
| `pnpm pack:windows` | Build, smoke-test, and zip Windows release artifacts + `SHA256SUMS.txt` |

Always run `pnpm --filter @recall/shared build` immediately after changing `packages/shared/src/index.ts`.

## 3. Non-Negotiable Architectural Invariants

1. **Canonical Multi-Client Idempotency & Monotonic Merge (`apps/server/src/db/repository.ts`)**
   - `upsertMemory` MUST deduplicate across Hub, `RecallEdge.exe`, `RecallDesktop.exe`, and Browser Extension (`v2ex_favorite` by `topicId`; `v2ex_reply` by `(topicId, replyAnchor)` or normalized `(url|topicId, myTrace)`; `v2ex_thank` by `topicId` + lowercase `counterpart` + UTC minute; `github_star` by lowercase `url`/`title`).
   - NEVER overwrite a non-empty `userNote` during external re-syncs.
   - NEVER downgrade richer `content`, `myTrace`, or non-empty `rawMeta` keys, and avoid relative/same-day timestamp jitter producing false `'updated'` rows (return `'unchanged'`).
   - GitHub re-syncs MUST preserve existing README content when README fetching is skipped for an already-indexed repo.

2. **Path Resolution (`apps/server/src/config.ts`)**
   - ALWAYS resolve defaults relative to `import.meta.url` (NEVER assume `process.cwd()` is repo root, because `pnpm dev` runs inside `apps/server`).
   - Support BOTH layouts:
     - Monorepo: `apps/server/{src,dist}` -> `<REPO_ROOT>/data` and `<REPO_ROOT>/apps/web/dist`
     - Standalone bundle: `hub/server.mjs` + `hub/web/index.html` -> `../data` and `./web`
   - Explicit `DATA_DIR` and `WEB_DIST_DIR` env vars always win.

3. **Loopback & LAN Proxy Bypass**
   - In both Node (`apps/server/src/net/proxy.ts`) and `.NET 4.8` (`apps/edge-desktop/RecallEdge.cs`), loopback and private LAN hosts (`localhost`, `127.*`, `::1`, `10.*`, `192.168.*`, `172.16-31.*`, single-label names) MUST bypass proxies (`_ws.Options.Proxy = null` in `.NET 4.8`, since `WebProxy` does not bypass `127.0.0.1` literals by default).
   - `socks5h` MUST perform remote DNS resolution (SOCKS5 ATYP `0x03`) without local DNS lookup.

4. **Multi-Turn Recall Chat & Tool-Calling (`apps/server/src/ai/chat.ts`, `client.ts`)**
   - ALWAYS pass `tools: RECALL_TOOLS` on every round; set `toolChoice: 'none'` on the final synthesis round instead of stripping `tools`.
   - Buffer `'auto'` rounds so leaked `<｜DSML｜...>` / `<tool_call>` markup is either recovered into real tool calls via `parseDsmlToolCalls` or stripped via `stripModelMarkup` before reaching the client.
   - `ChatView.tsx` must maintain `activeSessionIdRef` and handle both `{ type: 'session', sessionId, title }` and legacy `{ session }` SSE events outside the `JSON.parse` `try/catch`.

5. **Unified C# 5 Windows Desktop Architecture (`apps/edge-desktop/`)**
   - `.NET Framework 4.8` `csc.exe` ONLY supports **C# 5** syntax. Do NOT use string interpolation (`$"..."`), null-conditional (`?.`), `nameof`, `out var`, or expression-bodied members.
   - Keep `RecallEdge.exe` and `RecallDesktop.exe` sharing `RecallEdge.cs`, gating embedded Hub features behind `#if EMBEDDED_HUB` and `EmbeddedHubManager.cs`.
   - Always supervise child `node.exe` via Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) and never kill an externally reused Hub instance.
   - Serialize all `ClientWebSocket.SendAsync` calls with `_wsSendLock` (`SemaphoreSlim(1, 1)`).

6. **`queryTimeline` UTC Date-Prefix Contract**
   - Date-only `to` strings (`YYYY-MM-DD`) normalize to `YYYY-MM-DDT23:59:59.999Z` in `queryTimeline` so full end-day events are included. Maintain compatibility with tests in `apps/server/test/recall.test.ts`.

7. **Privacy, Live Process Safety & Git Hygiene**
   - NEVER kill a user's live server on port `3456` or mutate/pollute `d:\Workspace\Recallit\data\recall.db` during verification. Use an ephemeral port (e.g. `3499`) and `$env:TEMP\recall-verify*` (cleaned up afterwards), and `:memory:` `DatabaseSync` in Vitest.
   - NEVER commit `data/`, `**/data/`, `*.db*`, `dist/`, `dist-bundle/`, `release/`, `*.exe`, `*.zip`, `.env` (except `.env.example`), or real tokens/cookies/personal handles.
   - Do NOT force-push or push unless explicitly requested.
