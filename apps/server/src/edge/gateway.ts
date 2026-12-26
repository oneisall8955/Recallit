import type { WSContext } from 'hono/ws';
import type { EdgeMessage, EdgeNodeInfo, SyncRunRecord } from '@recall/shared';
import type { AlertService } from '../alerts/notifier.js';
import type { RecallRepository } from '../db/repository.js';

interface ConnectedNode {
  info: EdgeNodeInfo;
  ws: WSContext;
}

export interface EdgeGatewayOptions {
  alertService?: AlertService;
  offlineGraceMs?: number;
}

export class EdgeGateway {
  private readonly nodes = new Map<string, ConnectedNode>();
  private readonly runNodeMap = new Map<string, string>();
  private readonly offlineTimers = new Map<string, NodeJS.Timeout>();
  private readonly activeRunStats = new Map<
    string,
    { fetched: number; added: number; updated: number }
  >();
  private onRunFinished?: (
    runId: string,
    connector: string,
    status: SyncRunRecord['status'],
    error?: string | null,
  ) => void;
  private onNodeConnected?: (node: EdgeNodeInfo) => void;
  private alertService?: AlertService;
  private offlineGraceMs?: number;

  constructor(
    private readonly repo: RecallRepository,
    private readonly onNewItems?: () => void,
    options?: EdgeGatewayOptions,
  ) {
    this.alertService = options?.alertService;
    this.offlineGraceMs = options?.offlineGraceMs;
  }

  setAlertService(svc: AlertService): void {
    this.alertService = svc;
  }

  setOfflineGraceMs(ms: number | undefined): void {
    this.offlineGraceMs = ms;
  }

  setOnRunFinished(
    cb: (
      runId: string,
      connector: string,
      status: SyncRunRecord['status'],
      error?: string | null,
    ) => void,
  ): void {
    this.onRunFinished = cb;
  }

  setOnNodeConnected(cb: (node: EdgeNodeInfo) => void): void {
    this.onNodeConnected = cb;
  }

  clearTimers(): void {
    for (const timer of this.offlineTimers.values()) {
      clearTimeout(timer);
    }
    this.offlineTimers.clear();
  }

  getConnectedNodes(): EdgeNodeInfo[] {
    return Array.from(this.nodes.values()).map((n) => ({ ...n.info }));
  }

  registerSocket(ws: WSContext, fallbackNodeId: string): {
    handleMessage: (raw: string) => void;
    handleClose: () => void;
  } {
    let registeredNodeId = fallbackNodeId;

    const handleMessage = (raw: string) => {
      let msg: EdgeMessage;
      try {
        msg = JSON.parse(raw) as EdgeMessage;
      } catch {
        return;
      }

      if (msg.type === 'hello') {
        registeredNodeId = msg.nodeId || fallbackNodeId;
        const existingTimer = this.offlineTimers.get(registeredNodeId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          this.offlineTimers.delete(registeredNodeId);
        }

        const now = new Date().toISOString();
        const info: EdgeNodeInfo = {
          nodeId: registeredNodeId,
          name: msg.name || registeredNodeId,
          capabilities: Array.isArray(msg.capabilities) ? msg.capabilities : [],
          connectedAt: now,
          lastHeartbeat: now,
        };
        this.nodes.set(registeredNodeId, {
          info,
          ws,
        });
        this.repo.upsertKnownEdgeNode({
          nodeId: info.nodeId,
          name: info.name,
          capabilities: info.capabilities,
        });
        this.repo.resolveAlertsByDedupeKey(`edge_node_offline:${info.nodeId}`);
        this.onNodeConnected?.({ ...info });
        return;
      }

      if (msg.type === 'heartbeat') {
        const node = this.nodes.get(registeredNodeId);
        if (node) {
          node.info.lastHeartbeat = new Date().toISOString();
        }
        this.repo.touchKnownEdgeNode(registeredNodeId);
        try {
          ws.send(JSON.stringify({ type: 'heartbeat_ack', ts: Date.now() }));
        } catch {
          // Ignore send failure on closing socket
        }
        return;
      }

      if (msg.type === 'edge_alert') {
        const nodeId = msg.nodeId?.trim() || registeredNodeId;
        const nodeName =
          msg.nodeName?.trim() ||
          this.nodes.get(nodeId)?.info.name ||
          this.repo.getKnownEdgeNode(nodeId)?.name ||
          nodeId;

        if (typeof msg.authValid === 'boolean') {
          this.repo.updateEdgeNodeAuth(
            nodeId,
            msg.authValid ? 'valid' : 'invalid',
            msg.authValid ? null : msg.detail,
          );
          if (msg.authValid) {
            this.repo.resolveAlertsByDedupeKey(`edge_auth_expired:${nodeId}`);
            this.repo.resolveAlertsByDedupeKey(`edge_cloudflare_blocked:${nodeId}`);
          }
        }

        if (msg.severity !== 'info' && this.alertService) {
          void this.alertService.emitAlert({
            dedupeKey: `${msg.eventName}:${nodeId}`,
            eventName: msg.eventName,
            severity: msg.severity,
            source: msg.source || 'edge',
            nodeId,
            nodeName,
            title: msg.title,
            detail: msg.detail,
            meta: msg.meta,
          });
        }
        return;
      }

      if (msg.type === 'sync_batch') {
        const run = this.repo.getSyncRunById(msg.runId);
        if (run && run.status === 'cancelled') {
          return;
        }
        const stats = this.activeRunStats.get(msg.runId) ?? {
          fetched: 0,
          added: 0,
          updated: 0,
        };
        for (const item of msg.items) {
          stats.fetched += 1;
          const { record, action } = this.repo.upsertMemory({
            source: item.source,
            platform: item.platform,
            action: item.action,
            counterpart: item.counterpart ?? null,
            groupKey: item.groupKey ?? null,
            externalId: item.externalId,
            url: item.url ?? null,
            title: item.title,
            content: item.content ?? '',
            myTrace: item.myTrace ?? '',
            occurredAt: item.occurredAt,
            rawMeta: item.rawMeta ?? {},
          });
          if (action === 'inserted') {
            stats.added += 1;
            this.repo.recordSyncRunItem(msg.runId, record, 'added');
          } else if (action === 'updated') {
            stats.updated += 1;
            this.repo.recordSyncRunItem(msg.runId, record, 'updated');
          }
        }
        this.repo.updateSyncRunProgress(msg.runId, {
          itemsFetched: stats.fetched,
          itemsAdded: stats.added,
          itemsUpdated: stats.updated,
        });
        this.activeRunStats.set(msg.runId, stats);
        return;
      }

      if (msg.type === 'sync_complete') {
        const stats = this.activeRunStats.get(msg.runId) ?? {
          fetched: msg.itemsFetched,
          added: 0,
          updated: 0,
        };
        const finished = this.repo.finishSyncRun(msg.runId, {
          status: 'success',
          itemsFetched: stats.fetched,
          itemsAdded: stats.added,
          itemsUpdated: stats.updated,
          cursor: msg.cursor,
        });
        this.activeRunStats.delete(msg.runId);
        this.runNodeMap.delete(msg.runId);
        if (stats.added > 0 && this.onNewItems) {
          this.onNewItems();
        }
        this.onRunFinished?.(msg.runId, msg.connector, finished?.status ?? 'success', null);
        return;
      }

      if (msg.type === 'sync_error') {
        const stats = this.activeRunStats.get(msg.runId) ?? {
          fetched: 0,
          added: 0,
          updated: 0,
        };
        const isCancelled = /cancel|abort|停止/i.test(msg.error || '');
        const finished = this.repo.finishSyncRun(msg.runId, {
          status: isCancelled ? 'cancelled' : 'error',
          itemsFetched: stats.fetched,
          itemsAdded: stats.added,
          itemsUpdated: stats.updated,
          error: msg.error,
        });
        this.activeRunStats.delete(msg.runId);
        this.runNodeMap.delete(msg.runId);
        this.onRunFinished?.(
          msg.runId,
          msg.connector,
          finished?.status ?? (isCancelled ? 'cancelled' : 'error'),
          msg.error,
        );
      }
    };

    const handleClose = () => {
      if (this.nodes.get(registeredNodeId)?.ws !== ws) {
        return;
      }
      this.nodes.delete(registeredNodeId);
      const disconnectedNode = this.repo.markEdgeNodeDisconnected(registeredNodeId);
      if (!disconnectedNode) return;

      const prevTimer = this.offlineTimers.get(registeredNodeId);
      if (prevTimer) clearTimeout(prevTimer);

      const graceMs =
        this.offlineGraceMs !== undefined
          ? this.offlineGraceMs
          : Math.max(this.repo.getSettings().alerts.offlineGraceSeconds, 0) * 1000;

      const nodeIdCopy = registeredNodeId;
      const timer = setTimeout(() => {
        this.offlineTimers.delete(nodeIdCopy);
        if (this.nodes.has(nodeIdCopy)) return;
        const known = this.repo.getKnownEdgeNode(nodeIdCopy);
        if (!known || !known.monitorEnabled) return;
        if (!this.alertService) return;
        void this.alertService.emitAlert({
          dedupeKey: `edge_node_offline:${nodeIdCopy}`,
          eventName: 'edge_node_offline',
          severity: 'error',
          source: 'hub_monitor',
          nodeId: known.nodeId,
          nodeName: known.name,
          title: `边缘节点已掉线：${known.name}`,
          detail: `节点 ${known.name} (${known.nodeId}) 断开连接超过 ${Math.round(graceMs / 1000)} 秒仍未重连。`,
        });
      }, graceMs);
      timer.unref?.();
      this.offlineTimers.set(nodeIdCopy, timer);
    };

    return { handleMessage, handleClose };
  }

  dispatchSyncCommand(
    nodeId: string,
    command: Extract<EdgeMessage, { type: 'sync_command' }>,
  ): boolean {
    const node = this.nodes.get(nodeId);
    if (!node) return false;
    this.activeRunStats.set(command.runId, { fetched: 0, added: 0, updated: 0 });
    this.runNodeMap.set(command.runId, nodeId);
    node.ws.send(JSON.stringify(command));
    return true;
  }

  sendCancel(runId: string, connector: string): void {
    const payload = JSON.stringify({
      type: 'sync_cancel',
      runId,
      connector,
    } satisfies Extract<EdgeMessage, { type: 'sync_cancel' }>);

    const targetNodeId = this.runNodeMap.get(runId);
    if (targetNodeId) {
      const node = this.nodes.get(targetNodeId);
      if (node) {
        try {
          node.ws.send(payload);
        } catch {
          // Ignore send failure
        }
      }
      this.runNodeMap.delete(runId);
      return;
    }

    for (const node of this.nodes.values()) {
      try {
        node.ws.send(payload);
      } catch {
        // Ignore send failure
      }
    }
  }
}
