import crypto from 'node:crypto';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { createNodeWebSocket } from '@hono/node-ws';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { createApp, isValidEdgeToken } from './app.js';

const config = loadConfig();
const db = openDatabase(config.dbPath);

const { app, repo, edgeGateway, scheduler } = createApp(db, {
  webDistDir: config.webDistDir,
});

const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

function extractEdgeToken(req: { url: string; header: (name: string) => string | undefined }): string | null {
  try {
    const parsed = new URL(req.url, 'http://localhost');
    const queryToken = parsed.searchParams.get('token');
    if (queryToken) return queryToken.trim();
  } catch {
    // Ignore malformed URL
  }
  const auth = req.header('authorization') || req.header('Authorization');
  if (!auth) return null;
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return auth.trim();
}

app.get(
  '/ws/edge',
  async (c, next) => {
    const expected = repo.getSettings().edge.authToken;
    const provided = extractEdgeToken({
      url: c.req.url,
      header: (name) => c.req.header(name),
    });
    if (!isValidEdgeToken(provided, expected)) {
      return c.json({ error: 'Invalid or missing edge auth token' }, 401);
    }
    return next();
  },
  upgradeWebSocket(() => {
    const fallbackNodeId = `edge-${crypto.randomUUID().slice(0, 8)}`;
    let handlers: {
      handleMessage: (raw: string) => void;
      handleClose: () => void;
    } | null = null;

    return {
      onOpen(_evt, ws) {
        handlers = edgeGateway.registerSocket(ws, fallbackNodeId);
      },
      onMessage(evt) {
        const raw =
          typeof evt.data === 'string'
            ? evt.data
            : evt.data instanceof ArrayBuffer
              ? Buffer.from(evt.data).toString('utf8')
              : String(evt.data);
        handlers?.handleMessage(raw);
      },
      onClose() {
        handlers?.handleClose();
      },
      onError(err) {
        console.error('[EdgeWS] Socket error:', err);
        handlers?.handleClose();
      },
    };
  }),
);

scheduler.start();

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    console.log(
      `[Recall] Server listening at http://${info.address === '0.0.0.0' ? '127.0.0.1' : info.address}:${info.port} (DB: ${config.dbPath})`,
    );
  },
);

injectWebSocket(server as Server);

const shutdown = () => {
  console.log('[Recall] Shutting down...');
  scheduler.stop();
  server.close(() => {
    db.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
