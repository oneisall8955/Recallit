# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-slim AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@9.15.3 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY apps/site/package.json apps/site/

RUN pnpm install --frozen-lockfile

COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web

RUN pnpm build && pnpm --filter @recall/server bundle

FROM node:24-slim AS runner
WORKDIR /app

LABEL org.opencontainers.image.source="https://github.com/oneisall8955/Recallit" \
      org.opencontainers.image.description="Recall (留痕 / 觅迹) — Self-hosted personal memory & trace search hub" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3456 \
    DATA_DIR=/data \
    WEB_DIST_DIR=/app/web

COPY --from=builder /app/apps/server/dist-bundle/server.mjs /app/server.mjs
COPY --from=builder /app/apps/web/dist /app/web

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3456) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/server.mjs"]
