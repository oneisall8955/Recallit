import os from 'node:os';
import { pathToFileURL } from 'node:url';
import type { EdgeMessage } from '@recall/shared';
import { collectV2exMemories } from '../connectors/v2ex.js';

export interface EdgeAgentConfig {
  hubUrl: string;
  token: string;
  nodeId: string;
  name: string;
  v2exPat: string;
  v2exCookie: string;
  v2exUsername: string;
  heartbeatIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export interface EdgeAgentHandle {
  stop: () => void;
}

function buildAuthenticatedUrl(rawUrl: string, token: string): string {
  const parsed = new URL(rawUrl);
  if (token && !parsed.searchParams.has('token')) {
    parsed.searchParams.set('token', token);
  }
  return parsed.toString();
}

export function loadEdgeAgentConfigFromEnv(env: NodeJS.ProcessEnv = process.env): EdgeAgentConfig {
  const hubUrl = env.RECALL_HUB_URL?.trim() || 'ws://127.0.0.1:3456/ws/edge';
  const token = env.RECALL_EDGE_TOKEN?.trim() || '';
  const name = env.RECALL_EDGE_NAME?.trim() || os.hostname() || 'edge-node';
  const safeSlug = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'edge';
  const nodeId = env.RECALL_EDGE_NODE_ID?.trim() || `edge-${safeSlug}`;

  return {
    hubUrl,
    token,
    nodeId,
    name,
    v2exPat: env.V2EX_PAT?.trim() || '',
    v2exCookie: env.V2EX_COOKIE?.trim() || '',
    v2exUsername: env.V2EX_USERNAME?.trim() || '',
  };
}

/**
 * Starts the Recall Edge Agent using Node 24's built-in global WebSocket.
 * Auto-reconnects with exponential backoff and sends periodic heartbeats.
 */
export function startEdgeAgent(config: EdgeAgentConfig): EdgeAgentHandle {
  const heartbeatIntervalMs = config.heartbeatIntervalMs ?? 25_000;
  let stopped = false;
  let reconnectAttempt = 0;
  let socket: WebSocket | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const activeRunControllers = new Map<string, AbortController>();

  const clearHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const sendMessage = (msg: EdgeMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(msg));
    }
  };

  const reportEdgeAlert = (
    eventName: string,
    severity: 'error' | 'warning' | 'info',
    title: string,
    detail: string,
    authValid?: boolean,
  ) => {
    sendMessage({
      type: 'edge_alert',
      nodeId: config.nodeId,
      nodeName: config.name,
      eventName,
      severity,
      source: 'edge_cli',
      title,
      detail,
      ...(authValid !== undefined ? { authValid } : {}),
    });
  };

  const handleSyncCommand = async (
    command: Extract<EdgeMessage, { type: 'sync_command' }>,
  ) => {
    if (command.connector !== 'v2ex') {
      sendMessage({
        type: 'sync_error',
        runId: command.runId,
        connector: command.connector,
        error: `边缘节点暂不支持连接器：${command.connector}`,
      });
      return;
    }

    if (!config.v2exCookie && !config.v2exUsername && !config.v2exPat) {
      sendMessage({
        type: 'sync_error',
        runId: command.runId,
        connector: command.connector,
        error: '边缘节点未配置 V2EX_COOKIE / V2EX_USERNAME / V2EX_PAT',
      });
      return;
    }

    const controller = new AbortController();
    activeRunControllers.set(command.runId, controller);

    console.log(
      `[edge-agent] 开始执行 V2EX 同步任务 runId=${command.runId} mode=${command.mode}`,
    );

    try {
      const result = await collectV2exMemories({
        pat: config.v2exPat,
        cookie: config.v2exCookie,
        username: config.v2exUsername,
        full: command.mode === 'full',
        cursor: command.cursor,
        fetchFirstPageReplies: command.options?.fetchFirstPageReplies ?? true,
        syncThanks: command.options?.syncThanks ?? true,
        signal: controller.signal,
        fetchImpl: config.fetchImpl,
        onBatch: (items) => {
          if (controller.signal.aborted) return;
          sendMessage({
            type: 'sync_batch',
            runId: command.runId,
            connector: command.connector,
            items,
          });
        },
      });

      if (controller.signal.aborted) {
        console.log(`[edge-agent] 同步任务已取消 runId=${command.runId}`);
        return;
      }

      if (result.resolvedUsername && !config.v2exUsername) {
        config.v2exUsername = result.resolvedUsername;
      }

      if (result.warnings.length > 0) {
        console.warn(`[edge-agent] 同步提示: ${result.warnings.join(' | ')}`);
      }

      sendMessage({
        type: 'sync_complete',
        runId: command.runId,
        connector: command.connector,
        cursor: result.cursor,
        itemsFetched: result.items.length,
      });
      reportEdgeAlert(
        'edge_auth_recovered',
        'info',
        'CLI Edge V2EX 同步成功',
        `本次拉取 ${result.items.length} 条记录`,
        true,
      );
      console.log(
        `[edge-agent] 同步完成 runId=${command.runId} itemsFetched=${result.items.length}`,
      );
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        console.log(`[edge-agent] 同步任务已取消 runId=${command.runId}`);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const isAuthErr = /Cookie|未登录|已失效|Cloudflare|401|403/i.test(message);
      console.error(`[edge-agent] 同步失败 runId=${command.runId}: ${message}`);
      reportEdgeAlert(
        isAuthErr ? 'edge_auth_expired' : 'edge_sync_failed',
        'error',
        isAuthErr ? 'CLI Edge V2EX 授权异常' : 'CLI Edge V2EX 同步失败',
        message,
        isAuthErr ? false : undefined,
      );
      sendMessage({
        type: 'sync_error',
        runId: command.runId,
        connector: command.connector,
        error: message,
      });
    } finally {
      activeRunControllers.delete(command.runId);
    }
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return;
    const delays = [2000, 5000, 10000, 20000, 30000];
    const delay = delays[Math.min(reconnectAttempt, delays.length - 1)];
    reconnectAttempt += 1;
    console.log(`[edge-agent] 将在 ${Math.round(delay / 1000)}s 后重连 Hub...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    if (stopped) return;
    const url = buildAuthenticatedUrl(config.hubUrl, config.token);
    console.log(`[edge-agent] 正在连接 Hub: ${config.hubUrl} (node=${config.name})`);

    const ws = new WebSocket(url);
    socket = ws;

    ws.addEventListener('open', () => {
      reconnectAttempt = 0;
      console.log(`[edge-agent] 已连接 Hub，注册能力: ['v2ex']`);
      sendMessage({
        type: 'hello',
        nodeId: config.nodeId,
        name: config.name,
        capabilities: ['v2ex'],
      });
      clearHeartbeat();
      heartbeatTimer = setInterval(() => {
        sendMessage({ type: 'heartbeat', ts: Date.now() });
      }, heartbeatIntervalMs);
    });

    ws.addEventListener('message', (event) => {
      const raw = typeof event.data === 'string' ? event.data : String(event.data);
      let msg: EdgeMessage;
      try {
        msg = JSON.parse(raw) as EdgeMessage;
      } catch {
        return;
      }
      if (msg.type === 'sync_command') {
        void handleSyncCommand(msg);
      } else if (msg.type === 'sync_cancel') {
        const ctrl = activeRunControllers.get(msg.runId);
        if (ctrl) {
          console.log(`[edge-agent] 收到取消指令，中止 runId=${msg.runId}`);
          ctrl.abort();
        }
      }
    });

    ws.addEventListener('close', (event) => {
      clearHeartbeat();
      if (socket === ws) socket = null;
      if (!stopped) {
        console.warn(`[edge-agent] 连接关闭 (code=${event.code} reason=${event.reason || 'n/a'})`);
        scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      // Close handler will trigger reconnect
      console.warn('[edge-agent] WebSocket 连接出错');
    });
  };

  connect();

  return {
    stop: () => {
      stopped = true;
      clearHeartbeat();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (socket) {
        try {
          socket.close();
        } catch {
          // Ignore close errors during shutdown
        }
        socket = null;
      }
    },
  };
}

// Execute CLI when invoked directly via `node` or `tsx`
const isDirectEntry =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const cfg = loadEdgeAgentConfigFromEnv();
  if (!cfg.token) {
    console.warn('[edge-agent] 警告：未设置 RECALL_EDGE_TOKEN，如 Hub 开启鉴权将被拒绝连接。');
  }
  const handle = startEdgeAgent(cfg);

  const shutdown = () => {
    console.log('\n[edge-agent] 正在退出...');
    handle.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
