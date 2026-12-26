import type { SyncRunRecord, TriggerSyncResponse } from '@recall/shared';
import type { AlertService } from '../alerts/notifier.js';
import { syncGitHubStars } from '../connectors/github.js';
import { syncV2ex } from '../connectors/v2ex.js';
import type { RecallRepository } from '../db/repository.js';
import type { EdgeGateway } from '../edge/gateway.js';

export type SyncConnectorKey = 'github' | 'v2ex';

interface TriggerOptions {
  full?: boolean;
  preferEdge?: boolean;
  queueIfBusy?: boolean;
}

interface ActiveTask {
  runId: string;
  mode: 'incremental' | 'full';
  controller: AbortController;
  isEdge: boolean;
}

interface QueuedTask {
  runId: string;
  mode: 'incremental' | 'full';
  options: { full?: boolean; preferEdge?: boolean };
}

interface ConnectorState {
  active: ActiveTask | null;
  queued: QueuedTask | null;
}

export interface SyncCoordinatorOptions {
  edgeGateway?: EdgeGateway;
  alertService?: AlertService;
  onNewItems?: () => void;
  githubRunner?: typeof syncGitHubStars;
  v2exRunner?: typeof syncV2ex;
}

function toDbConnector(key: SyncConnectorKey): string {
  return key === 'github' ? 'github_star' : 'v2ex';
}

function toConnectorKey(connector: string): SyncConnectorKey | null {
  if (connector === 'github' || connector === 'github_star') return 'github';
  if (connector === 'v2ex') return 'v2ex';
  return null;
}

export class SyncCoordinator {
  private readonly states: Record<SyncConnectorKey, ConnectorState> = {
    github: { active: null, queued: null },
    v2ex: { active: null, queued: null },
  };
  private pendingEdgeV2exSync = false;
  private readonly edgeGateway?: EdgeGateway;
  private readonly alertService?: AlertService;
  private readonly onNewItems?: () => void;
  private readonly githubRunner: typeof syncGitHubStars;
  private readonly v2exRunner: typeof syncV2ex;

  constructor(
    private readonly repo: RecallRepository,
    options: SyncCoordinatorOptions = {},
  ) {
    this.edgeGateway = options.edgeGateway;
    this.alertService = options.alertService;
    this.onNewItems = options.onNewItems;
    this.githubRunner = options.githubRunner ?? syncGitHubStars;
    this.v2exRunner = options.v2exRunner ?? syncV2ex;

    this.edgeGateway?.setOnRunFinished((runId, connector, status, error) => {
      const key = toConnectorKey(connector);
      if (!key) return;
      this.handleSyncResultAlert(key, status, error ?? null);
      if (key === 'v2ex' && status === 'success') {
        this.pendingEdgeV2exSync = false;
      }
      const state = this.states[key];
      if (state.active?.runId === runId) {
        state.active = null;
        this.drainQueue(key);
      }
    });

    this.edgeGateway?.setOnNodeConnected((node) => {
      if (!this.pendingEdgeV2exSync) return;
      if (!node.capabilities.includes('v2ex')) return;
      if (!this.repo.getSettings().v2ex.enabled) return;
      this.pendingEdgeV2exSync = false;
      try {
        this.trigger('v2ex', { full: false, preferEdge: true, queueIfBusy: false });
      } catch (err) {
        console.error('[SyncCoordinator] Auto edge V2EX catch-up failed:', err);
      }
    });
  }

  getActiveCounts(): Record<string, { active: number; queued: number }> {
    return {
      github_star: {
        active: this.states.github.active ? 1 : 0,
        queued: this.states.github.queued ? 1 : 0,
      },
      v2ex: {
        active: this.states.v2ex.active ? 1 : 0,
        queued: this.states.v2ex.queued ? 1 : 0,
      },
    };
  }

  private handleSyncResultAlert(
    key: SyncConnectorKey,
    status: SyncRunRecord['status'],
    error: string | null,
  ): void {
    if (status === 'success') {
      if (key === 'github') {
        this.repo.resolveAlertsByDedupeKey('github_sync_failed');
        this.repo.resolveAlertsByDedupeKey('github_auth_failed');
      } else {
        this.repo.resolveAlertsByDedupeKey('v2ex_sync_failed');
        this.repo.resolveAlertsByDedupeKey('v2ex_auth_expired');
      }
      return;
    }

    if (status !== 'error' || !this.alertService) return;
    const msg = error || '未知错误';
    const isAuthError = /401|403|未登录|过期|失效|auth|token|cookie|unauthorized/i.test(msg);
    const eventName =
      key === 'github'
        ? isAuthError
          ? 'github_auth_failed'
          : 'github_sync_failed'
        : isAuthError
          ? 'v2ex_auth_expired'
          : 'v2ex_sync_failed';
    const label = key === 'github' ? 'GitHub Stars' : 'V2EX';
    const title = isAuthError ? `${label} 授权失效` : `${label} 同步失败`;

    void this.alertService.emitAlert({
      dedupeKey: eventName,
      eventName,
      severity: 'error',
      source: key === 'github' ? 'github_sync' : 'v2ex_sync',
      title,
      detail: msg,
    });
  }

  hasPendingEdgeV2exSync(): boolean {
    return this.pendingEdgeV2exSync;
  }

  private validateCredentials(key: SyncConnectorKey, preferEdge?: boolean): void {
    const settings = this.repo.getSettings();
    if (key === 'github') {
      if (!settings.github.token.trim()) {
        throw new Error('尚未配置 GitHub Personal Access Token');
      }
      return;
    }

    const hasEdgeV2ex = Boolean(
      preferEdge &&
        this.edgeGateway
          ?.getConnectedNodes()
          .some((n) => n.capabilities.includes('v2ex')),
    );
    if (hasEdgeV2ex) return;

    if (
      !settings.v2ex.pat.trim() &&
      !settings.v2ex.cookie.trim() &&
      !settings.v2ex.username.trim()
    ) {
      throw new Error('请先配置 V2EX PAT、Cookie 或用户名，或连接支持 V2EX 的边缘节点');
    }
  }

  private syncActiveState(key: SyncConnectorKey): void {
    const state = this.states[key];
    if (!state.active) return;
    const row = this.repo.getSyncRunById(state.active.runId);
    if (!row || (row.status !== 'running' && row.status !== 'queued')) {
      state.active = null;
    }
  }

  trigger(connectorKey: SyncConnectorKey, options: TriggerOptions = {}): TriggerSyncResponse {
    this.validateCredentials(connectorKey, options.preferEdge);
    this.syncActiveState(connectorKey);

    const state = this.states[connectorKey];
    const requestedMode: 'incremental' | 'full' = options.full ? 'full' : 'incremental';
    const dbConnector = toDbConnector(connectorKey);

    if (state.active) {
      if (state.queued) {
        const queuedRun = this.repo.getSyncRunById(state.queued.runId)!;
        return {
          run: queuedRun,
          disposition: 'already_queued',
          message: '已有同步任务在队列中等待，无需重复排队',
        };
      }

      if (state.active.mode === requestedMode && !options.queueIfBusy) {
        const activeRun = this.repo.getSyncRunById(state.active.runId)!;
        return {
          run: activeRun,
          disposition: 'already_running',
          message: '相同同步任务正在运行中，请勿重复提交',
        };
      }

      const queuedRun = this.repo.createSyncRun(dbConnector, requestedMode, 'queued');
      state.queued = {
        runId: queuedRun.id,
        mode: requestedMode,
        options: { full: options.full, preferEdge: options.preferEdge },
      };
      return {
        run: queuedRun,
        disposition: 'queued',
        message: '当前站点正在同步，已加入等待队列（前序完成后自动开始）',
      };
    }

    const run = this.repo.createSyncRun(dbConnector, requestedMode, 'running');
    const controller = new AbortController();
    state.active = {
      runId: run.id,
      mode: requestedMode,
      controller,
      isEdge: false,
    };

    this.launchRun(connectorKey, run, options, controller);
    return {
      run,
      disposition: 'started',
      message: '同步任务已启动',
    };
  }

  private launchRun(
    key: SyncConnectorKey,
    run: SyncRunRecord,
    options: { full?: boolean; preferEdge?: boolean },
    controller: AbortController,
  ): void {
    const task = async () => {
      let result: SyncRunRecord | null = null;
      try {
        if (key === 'github') {
          result = await this.githubRunner(this.repo, {
            full: Boolean(options.full),
            signal: controller.signal,
            existingRun: run,
            onNewItems: this.onNewItems,
          });
        } else {
          result = await this.v2exRunner(this.repo, {
            full: Boolean(options.full),
            preferEdge: Boolean(options.preferEdge),
            edgeGateway: this.edgeGateway,
            signal: controller.signal,
            existingRun: run,
            onNewItems: this.onNewItems,
          });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const current = this.repo.getSyncRunById(run.id);
        const isCancelled = controller.signal.aborted || current?.status === 'cancelled';
        result = this.repo.finishSyncRun(run.id, {
          status: isCancelled ? 'cancelled' : 'error',
          itemsFetched: current?.itemsFetched ?? 0,
          itemsAdded: current?.itemsAdded ?? 0,
          itemsUpdated: current?.itemsUpdated ?? 0,
          cursor: current?.cursor ?? null,
          error: isCancelled ? '用户手动停止了同步' : message,
        });
      } finally {
        if (result && (result.status === 'success' || result.status === 'error')) {
          this.handleSyncResultAlert(key, result.status, result.error);
        }
        if (key === 'v2ex' && result) {
          if (result.status === 'success') {
            this.pendingEdgeV2exSync = false;
          } else if (
            result.status === 'error' &&
            this.repo.getSettings().v2ex.enabled &&
            /cloudflare|edge|边缘|挑战|just a moment/i.test(result.error || '')
          ) {
            this.pendingEdgeV2exSync = true;
          }
        }
        const state = this.states[key];
        if (result?.status === 'running' && state.active?.runId === run.id) {
          // Edge-dispatched run continues asynchronously over WebSocket
          if (controller.signal.aborted) {
            this.edgeGateway?.sendCancel(run.id, toDbConnector(key));
            state.active = null;
            this.drainQueue(key);
          } else {
            state.active.isEdge = true;
          }
        } else if (state.active?.runId === run.id) {
          state.active = null;
          this.drainQueue(key);
        }
      }
    };

    void Promise.resolve().then(task);
  }

  private drainQueue(key: SyncConnectorKey): void {
    const state = this.states[key];
    if (state.active || !state.queued) return;

    const next = state.queued;
    state.queued = null;

    const existing = this.repo.getSyncRunById(next.runId);
    if (!existing || existing.status !== 'queued') {
      return;
    }

    const running = this.repo.markSyncRunRunning(next.runId);
    if (!running) return;

    const controller = new AbortController();
    state.active = {
      runId: running.id,
      mode: next.mode,
      controller,
      isEdge: false,
    };
    this.launchRun(key, running, next.options, controller);
  }

  stopRun(runId: string): SyncRunRecord | null {
    for (const key of ['github', 'v2ex'] as SyncConnectorKey[]) {
      const state = this.states[key];
      const dbConnector = toDbConnector(key);

      if (state.queued?.runId === runId) {
        state.queued = null;
        const current = this.repo.getSyncRunById(runId);
        return this.repo.finishSyncRun(runId, {
          status: 'cancelled',
          itemsFetched: current?.itemsFetched ?? 0,
          itemsAdded: current?.itemsAdded ?? 0,
          itemsUpdated: current?.itemsUpdated ?? 0,
          cursor: current?.cursor ?? null,
          error: '已取消排队',
        });
      }

      if (state.active?.runId === runId) {
        const wasEdge = state.active.isEdge;
        state.active.controller.abort();
        this.edgeGateway?.sendCancel(runId, dbConnector);

        const current = this.repo.getSyncRunById(runId);
        const cancelled = this.repo.finishSyncRun(runId, {
          status: 'cancelled',
          itemsFetched: current?.itemsFetched ?? 0,
          itemsAdded: current?.itemsAdded ?? 0,
          itemsUpdated: current?.itemsUpdated ?? 0,
          cursor: current?.cursor ?? null,
          error: '用户手动停止了同步',
        });

        if (wasEdge) {
          state.active = null;
          this.drainQueue(key);
        }
        return cancelled;
      }
    }

    // Orphaned DB row fallback (not tracked in memory)
    const existing = this.repo.getSyncRunById(runId);
    if (!existing) return null;
    if (existing.status === 'running' || existing.status === 'queued') {
      return this.repo.finishSyncRun(runId, {
        status: 'cancelled',
        itemsFetched: existing.itemsFetched,
        itemsAdded: existing.itemsAdded,
        itemsUpdated: existing.itemsUpdated,
        cursor: existing.cursor,
        error: existing.status === 'queued' ? '已取消排队' : '用户手动停止了同步',
      });
    }
    return existing;
  }

  stopConnector(connector: string): SyncRunRecord[] {
    const key = toConnectorKey(connector);
    if (!key) return [];

    const state = this.states[key];
    const stopped: SyncRunRecord[] = [];

    // Cancel queued first so stopping active won't auto-start it
    if (state.queued) {
      const q = this.stopRun(state.queued.runId);
      if (q) stopped.push(q);
    }
    if (state.active) {
      const a = this.stopRun(state.active.runId);
      if (a) stopped.push(a);
    }

    // Also cancel any orphaned DB running/queued rows for this connector
    const dbConnector = toDbConnector(key);
    const dbRuns = this.repo.listSyncRuns(dbConnector, 50);
    for (const r of dbRuns) {
      if (
        (r.status === 'running' || r.status === 'queued') &&
        !stopped.some((s) => s.id === r.id)
      ) {
        const s = this.stopRun(r.id);
        if (s) stopped.push(s);
      }
    }

    return stopped;
  }

  stopAll(): SyncRunRecord[] {
    this.pendingEdgeV2exSync = false;
    return [...this.stopConnector('github'), ...this.stopConnector('v2ex')];
  }
}
