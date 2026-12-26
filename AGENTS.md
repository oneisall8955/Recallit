# AGENTS.md

This file mirrors [AGENT.md](AGENT.md) for coding assistants that automatically load `AGENTS.md`. Please read **[AGENT.md](AGENT.md)** in full before making structural changes, and see **[README.md](README.md)** for user-facing documentation.

## Quick Commands

- `pnpm dev` — Run server (`:3456`) + Vite web HMR (`:5173`)
- `pnpm serve` — Build all packages and start single-port production server (`:3456`)
- `pnpm typecheck && pnpm test && pnpm build` — Full monorepo verification (`vitest` uses `:memory:` SQLite)
- `pnpm bundle:server` — Build single-file ESM bundle (`apps/server/dist-bundle/server.mjs`)
- `pnpm build:desktop` — Build `RecallEdge.exe` & `RecallDesktop.exe` (`.NET 4.8`, **C# 5 only**)
- `pnpm pack:windows` — Package & smoke-test Windows release archives + `SHA256SUMS.txt`

## Critical Rules

1. Run `pnpm --filter @recall/shared build` immediately after editing `packages/shared/src/index.ts`.
2. Preserve canonical multi-client idempotency and monotonic merges in `upsertMemory` (never overwrite `userNote` or downgrade richer metadata/READMEs).
3. Keep path resolution anchored to `import.meta.url` (supporting both monorepo and standalone `hub/server.mjs` + `hub/web`).
4. Bypass proxies for loopback/private LAN hosts in both Node (`proxy.ts`) and `.NET 4.8` (`RecallEdge.cs`).
5. Keep `apps/edge-desktop/*.cs` strictly **C# 5** compatible (no `$"..."`, `?.`, `nameof`, `out var`, or expression-bodied members).
6. Never kill live port `3456`, touch live `data/recall.db`, or commit `data/`, `*.db*`, `dist*/`, `release/`, `*.exe`, `*.zip`, or secrets.
