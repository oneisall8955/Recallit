import { execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';
import tls from 'node:tls';
import zlib from 'node:zlib';
import type { ProxySettings } from '@recall/shared';

const WIN_PROXY_CACHE_TTL_MS = 15_000;
const MAX_REDIRECTS = 5;

let winProxyCache: { value: string | null; expiresAt: number } | null = null;

export function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    clean === '127.0.0.1' ||
    clean === 'localhost' ||
    clean === '::1' ||
    clean === '0.0.0.0' ||
    clean.endsWith('.localhost')
  );
}

function normalizeProxyString(raw: string, fallbackProtocol = 'http'): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(https?|socks5h?|socks4a?|socks):\/\//i.test(trimmed)) {
    return trimmed.replace(/^socks:\/\//i, 'socks5h://').replace(/^socks4a?:\/\//i, 'socks5://');
  }
  return `${fallbackProtocol}://${trimmed}`;
}

function parseWindowsProxyServer(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!trimmed.includes('=')) {
    return normalizeProxyString(trimmed, 'http');
  }

  const entries = new Map<string, string>();
  for (const part of trimmed.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim().toLowerCase();
    const val = part.slice(eqIdx + 1).trim();
    if (key && val) entries.set(key, val);
  }

  if (entries.has('https')) {
    return normalizeProxyString(entries.get('https')!, 'http');
  }
  if (entries.has('http')) {
    return normalizeProxyString(entries.get('http')!, 'http');
  }
  if (entries.has('socks')) {
    return normalizeProxyString(entries.get('socks')!, 'socks5h');
  }
  const first = entries.values().next().value;
  return first ? normalizeProxyString(first, 'http') : null;
}

function readWindowsSystemProxy(): string | null {
  if (process.platform !== 'win32') return null;
  const now = Date.now();
  if (winProxyCache && winProxyCache.expiresAt > now) {
    return winProxyCache.value;
  }

  let detected: string | null = null;
  try {
    const output = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 },
    );

    const enableMatch = output.match(/^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)/im);
    const enabled = enableMatch
      ? Number.parseInt(enableMatch[1], enableMatch[1].startsWith('0x') ? 16 : 10) === 1
      : false;

    if (enabled) {
      const serverMatch = output.match(/^\s*ProxyServer\s+REG_SZ\s+(.+)$/im);
      if (serverMatch?.[1]) {
        detected = parseWindowsProxyServer(serverMatch[1]);
      }
    }
  } catch {
    detected = null;
  }

  winProxyCache = { value: detected, expiresAt: now + WIN_PROXY_CACHE_TTL_MS };
  return detected;
}

export function resolveEffectiveProxyUrl(proxy: ProxySettings): string | null {
  if (proxy.mode === 'direct') return null;

  if (proxy.mode === 'custom') {
    const rawHost = proxy.host.trim().replace(/^[a-z0-9+.-]+:\/\//i, '').replace(/\/+$/, '');
    const port = Number(proxy.port);
    if (!rawHost || !Number.isFinite(port) || port <= 0 || port > 65535) {
      return null;
    }
    const host =
      rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
    const protocol = proxy.protocol || 'http';
    const user = proxy.username?.trim() || '';
    const pass = proxy.password || '';
    const auth = user
      ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ''}@`
      : '';
    return `${protocol}://${auth}${host}:${port}`;
  }

  // 'system' mode
  const envProxy =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy;

  if (envProxy?.trim()) {
    return normalizeProxyString(envProxy, 'http');
  }

  return readWindowsSystemProxy();
}

export function maskProxyUrl(proxyUrl: string | null): string | null {
  if (!proxyUrl) return null;
  try {
    const parsed = new URL(proxyUrl);
    if (parsed.password) {
      parsed.password = '****';
    }
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return proxyUrl;
  }
}

class SocketReader {
  private buffer: Buffer = Buffer.alloc(0);
  private ended = false;
  private error: Error | null = null;
  private waiter: (() => void) | null = null;

  private readonly onData = (chunk: Buffer | string) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    this.buffer = this.buffer.length === 0 ? buf : Buffer.concat([this.buffer, buf]);
    this.wake();
  };

  private readonly onEnd = () => {
    this.ended = true;
    this.wake();
  };

  private readonly onError = (err: Error) => {
    this.error = err;
    this.wake();
  };

  constructor(private readonly socket: net.Socket) {
    socket.on('data', this.onData);
    socket.on('end', this.onEnd);
    socket.on('close', this.onEnd);
    socket.on('error', this.onError);
  }

  private wake() {
    if (this.waiter) {
      const fn = this.waiter;
      this.waiter = null;
      fn();
    }
  }

  async readExact(len: number): Promise<Buffer> {
    while (this.buffer.length < len) {
      if (this.error) throw this.error;
      if (this.ended) throw new Error('代理连接在握手期间提前关闭');
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
    const out = this.buffer.subarray(0, len);
    this.buffer = this.buffer.subarray(len);
    return out;
  }

  async readUntil(delimiter: Buffer, maxBytes = 16_384): Promise<Buffer> {
    while (true) {
      const idx = this.buffer.indexOf(delimiter);
      if (idx !== -1) {
        const end = idx + delimiter.length;
        const out = this.buffer.subarray(0, end);
        this.buffer = this.buffer.subarray(end);
        return out;
      }
      if (this.buffer.length > maxBytes) {
        throw new Error('代理响应头过长');
      }
      if (this.error) throw this.error;
      if (this.ended) throw new Error('代理连接在返回响应头前关闭');
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
    }
  }

  detach(): void {
    this.socket.off('data', this.onData);
    this.socket.off('end', this.onEnd);
    this.socket.off('close', this.onEnd);
    this.socket.off('error', this.onError);
    if (this.buffer.length > 0) {
      this.socket.unshift(this.buffer);
      this.buffer = Buffer.alloc(0);
    }
  }
}

function encodeIpv6Bytes(ip: string): Buffer {
  const parts = ip.split('::');
  const head = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const tail = parts.length > 1 && parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const missing = 8 - head.length - tail.length;
  const groups = [...head, ...Array<string>(Math.max(missing, 0)).fill('0'), ...tail];
  const buf = Buffer.alloc(16);
  for (let i = 0; i < 8; i += 1) {
    buf.writeUInt16BE(Number.parseInt(groups[i] || '0', 16), i * 2);
  }
  return buf;
}

const SOCKS5_ERRORS: Record<number, string> = {
  0x01: 'SOCKS5 代理通用失败',
  0x02: 'SOCKS5 规则集不允许连接',
  0x03: '网络不可达',
  0x04: '目标主机不可达',
  0x05: '目标拒绝连接',
  0x06: 'TTL 已过期',
  0x07: '不支持的命令',
  0x08: '不支持的地址类型',
};

function attachAbortDestroy(socket: net.Socket, signal?: AbortSignal): () => void {
  if (!signal) return () => {};
  const onAbort = () => {
    socket.destroy(new Error('请求已取消'));
  };
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener('abort', onAbort, { once: true });
  return () => signal.removeEventListener('abort', onAbort);
}

async function waitForSocketConnect(socket: net.Socket): Promise<void> {
  if (!socket.connecting) return;
  await new Promise<void>((resolve, reject) => {
    const onConnect = () => {
      socket.off('error', onError);
      resolve();
    };
    const onError = (err: Error) => {
      socket.off('connect', onConnect);
      reject(err);
    };
    socket.once('connect', onConnect);
    socket.once('error', onError);
  });
}

async function openSocks5Tunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, '');
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : 1080;
  const username = proxyUrl.username ? decodeURIComponent(proxyUrl.username) : '';
  const password = proxyUrl.password ? decodeURIComponent(proxyUrl.password) : '';
  const hasAuth = username.length > 0;
  const forceRemoteDns = proxyUrl.protocol.toLowerCase() === 'socks5h:';

  const socket = net.connect({ host: proxyHost, port: proxyPort });
  const detachAbort = attachAbortDestroy(socket, signal);
  const reader = new SocketReader(socket);

  try {
    await waitForSocketConnect(socket);

    // RFC 1928 method negotiation
    const greeting = hasAuth
      ? Buffer.from([0x05, 0x02, 0x00, 0x02])
      : Buffer.from([0x05, 0x01, 0x00]);
    socket.write(greeting);

    const methodReply = await reader.readExact(2);
    if (methodReply[0] !== 0x05) {
      throw new Error(`SOCKS5 协议版本异常: ${methodReply[0]}`);
    }
    const chosenMethod = methodReply[1];

    if (chosenMethod === 0x02) {
      if (!hasAuth) {
        throw new Error('SOCKS5 代理要求提供账号与密码');
      }
      const userBuf = Buffer.from(username, 'utf8');
      const passBuf = Buffer.from(password, 'utf8');
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw new Error('SOCKS5 用户名或密码过长（最大 255 字节）');
      }
      const authPacket = Buffer.concat([
        Buffer.from([0x01, userBuf.length]),
        userBuf,
        Buffer.from([passBuf.length]),
        passBuf,
      ]);
      socket.write(authPacket);
      const authReply = await reader.readExact(2);
      if (authReply[1] !== 0x00) {
        throw new Error('SOCKS5 账号或密码认证失败');
      }
    } else if (chosenMethod === 0xff) {
      throw new Error('SOCKS5 代理拒绝了认证方式');
    } else if (chosenMethod !== 0x00) {
      throw new Error(`SOCKS5 返回了不支持的认证方式: ${chosenMethod}`);
    }

    // RFC 1928 CONNECT request
    const cleanHost = targetHost.replace(/^\[|\]$/g, '');
    let addrPart: Buffer;
    if (forceRemoteDns) {
      const hostBuf = Buffer.from(cleanHost, 'utf8');
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    } else if (net.isIPv4(cleanHost)) {
      addrPart = Buffer.from([0x01, ...cleanHost.split('.').map((n) => Number(n))]);
    } else if (net.isIPv6(cleanHost)) {
      addrPart = Buffer.concat([Buffer.from([0x04]), encodeIpv6Bytes(cleanHost)]);
    } else {
      const hostBuf = Buffer.from(cleanHost, 'utf8');
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    }

    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]));

    const replyHead = await reader.readExact(4);
    if (replyHead[0] !== 0x05) {
      throw new Error(`SOCKS5 CONNECT 响应版本异常: ${replyHead[0]}`);
    }
    if (replyHead[1] !== 0x00) {
      throw new Error(SOCKS5_ERRORS[replyHead[1]] || `SOCKS5 CONNECT 失败 (code=${replyHead[1]})`);
    }

    const atyp = replyHead[3];
    if (atyp === 0x01) {
      await reader.readExact(4 + 2);
    } else if (atyp === 0x04) {
      await reader.readExact(16 + 2);
    } else if (atyp === 0x03) {
      const lenBuf = await reader.readExact(1);
      await reader.readExact(lenBuf[0] + 2);
    }

    reader.detach();
    detachAbort();
    return socket;
  } catch (err) {
    reader.detach();
    detachAbort();
    socket.destroy();
    throw err;
  }
}

function buildProxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined;
  const user = proxyUrl.username ? decodeURIComponent(proxyUrl.username) : '';
  const pass = proxyUrl.password ? decodeURIComponent(proxyUrl.password) : '';
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

async function openHttpConnectTunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, '');
  const isTlsProxy = proxyUrl.protocol.toLowerCase() === 'https:';
  const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : isTlsProxy ? 443 : 80;
  const authHeader = buildProxyAuthHeader(proxyUrl);

  const socket: net.Socket = isTlsProxy
    ? tls.connect({ host: proxyHost, port: proxyPort, servername: proxyHost })
    : net.connect({ host: proxyHost, port: proxyPort });

  const detachAbort = attachAbortDestroy(socket, signal);
  const reader = new SocketReader(socket);

  try {
    await new Promise<void>((resolve, reject) => {
      const eventName = isTlsProxy ? 'secureConnect' : 'connect';
      const onReady = () => {
        socket.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        socket.off(eventName, onReady);
        reject(err);
      };
      socket.once(eventName, onReady);
      socket.once('error', onError);
    });

    const hostHeader =
      targetHost.includes(':') && !targetHost.startsWith('[')
        ? `[${targetHost}]`
        : targetHost;
    const lines = [
      `CONNECT ${hostHeader}:${targetPort} HTTP/1.1`,
      `Host: ${hostHeader}:${targetPort}`,
      'Proxy-Connection: keep-alive',
    ];
    if (authHeader) {
      lines.push(`Proxy-Authorization: ${authHeader}`);
    }
    lines.push('', '');
    socket.write(lines.join('\r\n'));

    const headerBuf = await reader.readUntil(Buffer.from('\r\n\r\n'));
    const statusLine = headerBuf.toString('latin1').split('\r\n')[0] || '';
    const match = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})(?:\s+(.*))?/i);
    const statusCode = match ? Number(match[1]) : 0;
    if (statusCode < 200 || statusCode >= 300) {
      throw new Error(`HTTP 代理 CONNECT 失败: ${statusLine || `status=${statusCode}`}`);
    }

    reader.detach();
    detachAbort();
    return socket;
  } catch (err) {
    reader.detach();
    detachAbort();
    socket.destroy();
    throw err;
  }
}

async function normalizeBodyBuffer(body: BodyInit | null | undefined): Promise<Buffer | undefined> {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof URLSearchParams) {
    return Buffer.from(body.toString(), 'utf8');
  }
  if (body instanceof Blob) {
    return Buffer.from(await body.arrayBuffer());
  }
  const resp = new Response(body);
  return Buffer.from(await resp.arrayBuffer());
}

async function sendSingleProxiedRequest(
  proxyUrl: URL,
  targetUrl: URL,
  method: string,
  headers: Headers,
  bodyBuf: Buffer | undefined,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const proxyProto = proxyUrl.protocol.toLowerCase();
  const isSocks = proxyProto === 'socks5:' || proxyProto === 'socks5h:';
  const targetIsHttps = targetUrl.protocol.toLowerCase() === 'https:';
  const targetPort = targetUrl.port ? Number(targetUrl.port) : targetIsHttps ? 443 : 80;
  const targetHost = targetUrl.hostname.replace(/^\[|\]$/g, '');

  const outHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    outHeaders[key] = value;
  });
  if (!('host' in outHeaders)) {
    outHeaders.host = targetUrl.host;
  }
  if (!('accept-encoding' in outHeaders)) {
    outHeaders['accept-encoding'] = 'gzip, deflate, br';
  }
  if (bodyBuf && !('content-length' in outHeaders)) {
    outHeaders['content-length'] = String(bodyBuf.length);
  }

  // Case 1: Plain HTTP target over HTTP/HTTPS proxy (absolute URI request)
  if (!isSocks && !targetIsHttps) {
    const authHeader = buildProxyAuthHeader(proxyUrl);
    if (authHeader) {
      outHeaders['proxy-authorization'] = authHeader;
    }
    const isTlsProxy = proxyProto === 'https:';
    const proxyPort = proxyUrl.port ? Number(proxyUrl.port) : isTlsProxy ? 443 : 80;
    const requester = isTlsProxy ? https.request : http.request;

    return new Promise<Response>((resolve, reject) => {
      const req = requester(
        {
          hostname: proxyUrl.hostname.replace(/^\[|\]$/g, ''),
          port: proxyPort,
          method,
          path: targetUrl.href,
          headers: outHeaders,
          signal,
        },
        (res) => resolve(nodeResponseToFetchResponse(res, method)),
      );
      req.on('error', reject);
      if (bodyBuf) req.write(bodyBuf);
      req.end();
    });
  }

  // Case 2: Tunnel required (HTTPS target over HTTP/HTTPS proxy, or any target over SOCKS5/SOCKS5h)
  const rawSocket = isSocks
    ? await openSocks5Tunnel(proxyUrl, targetHost, targetPort, signal)
    : await openHttpConnectTunnel(proxyUrl, targetHost, targetPort, signal);

  let streamSocket: net.Socket = rawSocket;
  if (targetIsHttps) {
    const tlsSocket = tls.connect({
      socket: rawSocket,
      servername: net.isIP(targetHost) ? undefined : targetHost,
    });
    const detachAbort = attachAbortDestroy(tlsSocket, signal);
    try {
      await new Promise<void>((resolve, reject) => {
        const onReady = () => {
          tlsSocket.off('error', onError);
          resolve();
        };
        const onError = (err: Error) => {
          tlsSocket.off('secureConnect', onReady);
          reject(err);
        };
        tlsSocket.once('secureConnect', onReady);
        tlsSocket.once('error', onError);
      });
      detachAbort();
    } catch (err) {
      detachAbort();
      tlsSocket.destroy();
      throw err;
    }
    streamSocket = tlsSocket;
  }

  const reqPath = `${targetUrl.pathname || '/'}${targetUrl.search || ''}`;
  const agent = new http.Agent({ keepAlive: false });
  (agent as unknown as { createConnection: () => net.Socket }).createConnection = () =>
    streamSocket;

  return new Promise<Response>((resolve, reject) => {
    const req = http.request(
      {
        hostname: targetHost,
        port: targetPort,
        method,
        path: reqPath,
        headers: outHeaders,
        agent,
        signal,
      },
      (res) => resolve(nodeResponseToFetchResponse(res, method)),
    );
    req.on('error', (err) => {
      streamSocket.destroy();
      reject(err);
    });
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function nodeResponseToFetchResponse(res: http.IncomingMessage, method: string): Response {
  const status = res.statusCode ?? 500;
  const statusText = res.statusMessage ?? '';
  const responseHeaders = new Headers();

  for (const [key, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) responseHeaders.append(key, item);
    } else {
      responseHeaders.set(key, value);
    }
  }

  const noBody = status === 204 || status === 304 || method.toUpperCase() === 'HEAD';
  if (noBody) {
    res.resume();
    return new Response(null, { status, statusText, headers: responseHeaders });
  }

  const encoding = (res.headers['content-encoding'] || '').toLowerCase().trim();
  let readable: Readable = res;

  if (encoding === 'gzip' || encoding === 'x-gzip') {
    const gunzip = zlib.createGunzip();
    res.on('error', (err) => gunzip.destroy(err));
    readable = res.pipe(gunzip);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
  } else if (encoding === 'deflate') {
    const inflate = zlib.createInflate();
    res.on('error', (err) => inflate.destroy(err));
    readable = res.pipe(inflate);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
  } else if (encoding === 'br') {
    const brotli = zlib.createBrotliDecompress();
    res.on('error', (err) => brotli.destroy(err));
    readable = res.pipe(brotli);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
  }

  const webStream = Readable.toWeb(readable) as ReadableStream<Uint8Array>;
  return new Response(webStream, { status, statusText, headers: responseHeaders });
}

export function createProxiedFetch(getProxy: () => ProxySettings): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const proxyUrlStr = resolveEffectiveProxyUrl(getProxy());
    const requestUrl =
      input instanceof Request
        ? new URL(input.url)
        : input instanceof URL
          ? new URL(input.href)
          : new URL(input);

    if (!proxyUrlStr || isLoopbackHost(requestUrl.hostname)) {
      return fetch(input, init);
    }

    const proxyUrl = new URL(proxyUrlStr);
    let method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    }
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const redirectMode = init?.redirect ?? (input instanceof Request ? input.redirect : 'follow');

    let bodyBuf =
      init?.body !== undefined
        ? await normalizeBodyBuffer(init.body)
        : input instanceof Request && method !== 'GET' && method !== 'HEAD'
          ? Buffer.from(await input.clone().arrayBuffer())
          : undefined;

    let currentUrl = requestUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (isLoopbackHost(currentUrl.hostname)) {
        return fetch(currentUrl.href, {
          method,
          headers,
          body: bodyBuf ? new Uint8Array(bodyBuf) : undefined,
          signal,
          redirect: redirectMode,
        });
      }

      const response = await sendSingleProxiedRequest(
        proxyUrl,
        currentUrl,
        method,
        headers,
        bodyBuf,
        signal,
      );

      if (
        redirectMode === 'follow' &&
        hop < MAX_REDIRECTS &&
        [301, 302, 303, 307, 308].includes(response.status)
      ) {
        const location = response.headers.get('location');
        if (location) {
          await response.body?.cancel().catch(() => {});
          const nextUrl = new URL(location, currentUrl);
          if (nextUrl.origin !== currentUrl.origin) {
            headers.delete('authorization');
            headers.delete('cookie');
          }
          headers.delete('host');
          if (
            response.status === 303 ||
            ((response.status === 301 || response.status === 302) &&
              method !== 'GET' &&
              method !== 'HEAD')
          ) {
            method = 'GET';
            bodyBuf = undefined;
            headers.delete('content-length');
            headers.delete('content-type');
          }
          currentUrl = nextUrl;
          continue;
        }
      }

      return response;
    }

    throw new Error(`重定向次数超过上限 (${MAX_REDIRECTS})`);
  };
}

export async function testProxyConnectivity(
  proxy: ProxySettings,
  targetUrl = 'https://api.github.com/zen',
): Promise<{
  ok: boolean;
  effectiveProxy: string | null;
  status?: number;
  latencyMs: number;
  error?: string;
}> {
  const started = Date.now();
  const effectiveRaw = resolveEffectiveProxyUrl(proxy);
  const effectiveProxy = maskProxyUrl(effectiveRaw);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const proxiedFetch = createProxiedFetch(() => proxy);
    const res = await proxiedFetch(targetUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Recall-App/0.1',
      },
      signal: controller.signal,
    });
    const latencyMs = Date.now() - started;
    await res.body?.cancel().catch(() => {});
    return {
      ok: res.status >= 200 && res.status < 500,
      effectiveProxy,
      status: res.status,
      latencyMs,
      ...(res.status >= 500 ? { error: `目标返回 HTTP ${res.status}` } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      effectiveProxy,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
