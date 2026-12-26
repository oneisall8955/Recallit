import http from 'node:http';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { ProxySettings, SyncRunDetailResponse, SyncRunsListResponse } from '@recall/shared';
import { createApp } from '../src/app.js';
import { syncGitHubStars } from '../src/connectors/github.js';
import { syncV2ex } from '../src/connectors/v2ex.js';
import { runMigrations } from '../src/db/index.js';
import { RecallRepository } from '../src/db/repository.js';
import { createProxiedFetch, isLoopbackHost } from '../src/net/proxy.js';

function createTestDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  runMigrations(db);
  return { db, repo: new RecallRepository(db) };
}

function listenOnEphemeral<T extends net.Server>(server: T): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') resolve(addr.port);
      else reject(new Error('Failed to obtain ephemeral port'));
    });
  });
}

function closeServer(server: net.Server): Promise<void> {
  if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('Proxy fetcher (local TCP mock servers)', () => {
  it('detects loopback hosts accurately', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('example.test')).toBe(false);
  });

  it('performs RFC 1929 auth and sends ATYP 0x03 remote domain hostname for socks5h://', async () => {
    const observed = {
      methods: [] as number[],
      username: '',
      password: '',
      atyp: -1,
      host: '',
      port: -1,
      requestLine: '',
    };

    const server = net.createServer((socket) => {
      let stage: 'greeting' | 'auth' | 'connect' | 'http' = 'greeting';
      let buf = Buffer.alloc(0);

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);

        while (buf.length > 0) {
          if (stage === 'greeting') {
            if (buf.length < 2) return;
            const nMethods = buf[1];
            if (buf.length < 2 + nMethods) return;
            observed.methods = Array.from(buf.subarray(0, 2 + nMethods));
            buf = buf.subarray(2 + nMethods);
            // Select username/password auth (0x02)
            socket.write(Buffer.from([0x05, 0x02]));
            stage = 'auth';
          } else if (stage === 'auth') {
            if (buf.length < 2) return;
            const uLen = buf[1];
            if (buf.length < 2 + uLen + 1) return;
            const pLen = buf[2 + uLen];
            if (buf.length < 2 + uLen + 1 + pLen) return;
            observed.username = buf.subarray(2, 2 + uLen).toString('utf8');
            observed.password = buf.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
            buf = buf.subarray(3 + uLen + pLen);
            // Auth success
            socket.write(Buffer.from([0x01, 0x00]));
            stage = 'connect';
          } else if (stage === 'connect') {
            if (buf.length < 5) return;
            const atyp = buf[3];
            observed.atyp = atyp;
            if (atyp === 0x03) {
              const hostLen = buf[4];
              if (buf.length < 5 + hostLen + 2) return;
              observed.host = buf.subarray(5, 5 + hostLen).toString('utf8');
              observed.port = buf.readUInt16BE(5 + hostLen);
              buf = buf.subarray(5 + hostLen + 2);
              // SOCKS5 succeeded reply with dummy IPv4 bind addr
              socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              stage = 'http';
            } else {
              socket.destroy(new Error(`Expected ATYP 0x03, got ${atyp}`));
              return;
            }
          } else if (stage === 'http') {
            const text = buf.toString('utf8');
            if (!text.includes('\r\n\r\n')) return;
            observed.requestLine = text.split('\r\n')[0];
            const body = JSON.stringify({ ok: true, via: 'socks5h' });
            socket.end(
              `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
            );
            buf = Buffer.alloc(0);
            return;
          }
        }
      });
    });

    const port = await listenOnEphemeral(server);
    try {
      const proxy: ProxySettings = {
        mode: 'custom',
        protocol: 'socks5h',
        host: '127.0.0.1',
        port,
        username: 'alice',
        password: 'secret-password',
      };
      const proxiedFetch = createProxiedFetch(() => proxy);
      const res = await proxiedFetch('http://example.test:8080/ping');
      expect(res.status).toBe(200);
      const data = (await res.json()) as { ok: boolean; via: string };
      expect(data).toEqual({ ok: true, via: 'socks5h' });
      expect(observed.methods[0]).toBe(0x05);
      expect(observed.methods).toContain(0x02);
      expect(observed.username).toBe('alice');
      expect(observed.password).toBe('secret-password');
      expect(observed.atyp).toBe(0x03);
      expect(observed.host).toBe('example.test');
      expect(observed.port).toBe(8080);
      expect(observed.requestLine).toContain('GET /ping HTTP/1.1');
    } finally {
      await closeServer(server);
    }
  });

  it('sends Proxy-Authorization: Basic header through local http:// proxy', async () => {
    let seenAuth = '';
    let seenUrl = '';

    const proxyServer = http.createServer((req, res) => {
      seenAuth = String(req.headers['proxy-authorization'] ?? '');
      seenUrl = String(req.url ?? '');
      const body = JSON.stringify({ proxied: true });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(body);
    });

    const port = await listenOnEphemeral(proxyServer);
    try {
      const proxy: ProxySettings = {
        mode: 'custom',
        protocol: 'http',
        host: '127.0.0.1',
        port,
        username: 'bob',
        password: 'pw!',
      };
      const proxiedFetch = createProxiedFetch(() => proxy);
      const res = await proxiedFetch('http://example.test/proxied');
      expect(res.status).toBe(200);
      const data = (await res.json()) as { proxied: boolean };
      expect(data.proxied).toBe(true);
      const expectedAuth = `Basic ${Buffer.from('bob:pw!').toString('base64')}`;
      expect(seenAuth).toBe(expectedAuth);
      expect(seenUrl).toBe('http://example.test/proxied');
    } finally {
      await closeServer(proxyServer);
    }
  });

  it('bypasses custom proxy for loopback targets and validates POST /api/settings/test-proxy', async () => {
    let proxyHits = 0;
    const proxyServer = http.createServer((_req, res) => {
      proxyHits += 1;
      res.writeHead(502);
      res.end('should not be hit');
    });
    const proxyPort = await listenOnEphemeral(proxyServer);

    const targetServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', connection: 'close' });
      res.end('direct loopback ok');
    });
    const targetPort = await listenOnEphemeral(targetServer);

    const { db } = createTestDb();
    const { app, scheduler } = createApp(db);

    try {
      const res = await app.request('/api/settings/test-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'custom',
          protocol: 'http',
          host: '127.0.0.1',
          port: proxyPort,
          targetUrl: `http://127.0.0.1:${targetPort}/zen`,
        }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        ok: boolean;
        status?: number;
        effectiveProxy: string | null;
        latencyMs: number;
      };
      expect(json.ok).toBe(true);
      expect(json.status).toBe(200);
      expect(json.latencyMs).toBeGreaterThanOrEqual(0);
      expect(proxyHits).toBe(0);

      // Invalid port validation via Zod (must be 1..65535)
      const invalidPortRes = await app.request('/api/settings/test-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'custom',
          protocol: 'socks5h',
          host: '127.0.0.1',
          port: 99999,
          targetUrl: `http://127.0.0.1:${targetPort}/zen`,
        }),
      });
      expect(invalidPortRes.status).toBe(400);

      // Unreachable custom proxy returns ok: false with an error message (offline check)
      const closedProbe = net.createServer();
      const closedPort = await listenOnEphemeral(closedProbe);
      await closeServer(closedProbe);
      const failRes = await app.request('/api/settings/test-proxy', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'custom',
          protocol: 'socks5h',
          host: '127.0.0.1',
          port: closedPort,
          targetUrl: 'http://example.test/ping',
        }),
      });
      expect(failRes.status).toBe(200);
      const failJson = (await failRes.json()) as { ok: boolean; error?: string };
      expect(failJson.ok).toBe(false);
      expect(failJson.error).toBeTruthy();
    } finally {
      scheduler.stop();
      db.close();
      await closeServer(proxyServer);
      await closeServer(targetServer);
    }
  });
});

describe('Itemized Sync History (sync_run_items)', () => {
  it('records itemized sync items across GitHub, V2EX, and POST /api/ingest/events', async () => {
    const { db } = createTestDb();
    const { app, repo, scheduler } = createApp(db);

    // 1. Mocked GitHub sync
    repo.saveSettings({
      github: { token: 'ghp_test', username: 'octo', fetchReadme: false, enabled: true },
    });
    const ghRun = await syncGitHubStars(repo, {
      fetchImpl: async () =>
        new Response(
          JSON.stringify([
            {
              starred_at: '2026-12-26T09:00:00Z',
              repo: {
                id: 5001,
                full_name: 'NebuSec/ArtexPot',
                name: 'ArtexPot',
                owner: { login: 'NebuSec' },
                html_url: 'https://github.com/NebuSec/ArtexPot',
                description: 'Honeypot',
                language: 'Go',
                stargazers_count: 1000,
                topics: ['security'],
              },
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });
    expect(ghRun.status).toBe('success');
    expect(ghRun.itemsAdded).toBe(1);

    // 2. Mocked V2EX sync
    repo.saveSettings({
      v2ex: { cookie: 'A2="secret"', username: 'liuzc', fetchFirstPageReplies: true, syncThanks: true, enabled: true },
    });
    const v2Run = await syncV2ex(repo, {
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('/my/topics')) {
          return new Response(
            '<div class="cell item"><span class="item_title"><a href="/t/1100123">蜜罐工具讨论</a></span></div>',
            { status: 200 },
          );
        }
        if (url.includes('/balance')) {
          return new Response(
            '<table><tr><td>2026-12-26 14:47:49 +08:00</td><td>发送谢意</td><td>-10</td><td>100</td><td>感谢 <a href="/member/Greenm">Greenm</a> 的回复 › <a href="/t/1100123#reply4">蜜罐工具讨论</a></td></tr></table>',
            { status: 200 },
          );
        }
        if (url.includes('/t/1100123')) {
          return new Response(
            '<h1>蜜罐工具讨论</h1><div id="r_4"><span class="no">4</span><strong><a href="/member/Greenm">Greenm</a></strong><div class="reply_content">推荐 https://github.com/NebuSec/ArtexPot</div></div>',
            { status: 200 },
          );
        }
        return new Response('<html></html>', { status: 200 });
      },
    });
    expect(v2Run.status).toBe('success');
    expect(v2Run.itemsAdded).toBe(2);

    // 3. Ingest API push (agent_chat)
    const ingestRes = await app.request('/api/ingest/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        events: [
          {
            platform: 'agent_chat',
            action: 'chatted',
            groupKey: 'claude-sync-history-test',
            counterpart: 'Claude Code',
            title: '代理与同步记录设计',
            content: '完成 socks5h 代理与 sync_run_items 方案',
            occurredAt: '2026-12-26T10:00:00.000Z',
          },
        ],
      }),
    });
    expect(ingestRes.status).toBe(200);

    // 4. GET /api/sync/runs lists all 3 connectors
    const listRes = await app.request('/api/sync/runs?limit=20');
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as SyncRunsListResponse;
    expect(listData.runs.length).toBeGreaterThanOrEqual(3);
    expect(listData.connectors).toContain('github_star');
    expect(listData.connectors).toContain('v2ex');
    expect(listData.connectors).toContain('agent_chat');

    // 5. Filter by connector & inspect GET /api/sync/runs/:id itemized entries
    const ghListRes = await app.request('/api/sync/runs?connector=github_star');
    const ghList = (await ghListRes.json()) as SyncRunsListResponse;
    expect(ghList.runs).toHaveLength(1);

    const ghDetailRes = await app.request(`/api/sync/runs/${ghRun.id}`);
    expect(ghDetailRes.status).toBe(200);
    const ghDetail = (await ghDetailRes.json()) as SyncRunDetailResponse;
    expect(ghDetail.items).toHaveLength(1);
    expect(ghDetail.items[0]).toMatchObject({
      changeType: 'added',
      title: 'NebuSec/ArtexPot',
      platform: 'github',
      action: 'starred',
    });

    const v2DetailRes = await app.request(`/api/sync/runs/${v2Run.id}`);
    expect(v2DetailRes.status).toBe(200);
    const v2Detail = (await v2DetailRes.json()) as SyncRunDetailResponse;
    expect(v2Detail.items).toHaveLength(2);
    expect(v2Detail.items.every((i) => i.changeType === 'added')).toBe(true);

    const ingestRun = listData.runs.find((r) => r.connector === 'agent_chat')!;
    const ingestDetailRes = await app.request(`/api/sync/runs/${ingestRun.id}`);
    expect(ingestDetailRes.status).toBe(200);
    const ingestDetail = (await ingestDetailRes.json()) as SyncRunDetailResponse;
    expect(ingestDetail.items).toHaveLength(1);
    expect(ingestDetail.items[0].title).toBe('代理与同步记录设计');

    // 6. Unknown run id -> 404
    const missingRes = await app.request('/api/sync/runs/non-existent-run-id');
    expect(missingRes.status).toBe(404);

    scheduler.stop();
    db.close();
  });
});
