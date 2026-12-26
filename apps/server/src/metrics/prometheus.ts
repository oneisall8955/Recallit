import type { RecallRepository } from '../db/repository.js';
import type { EdgeGateway } from '../edge/gateway.js';
import type { SyncCoordinator } from '../sync/coordinator.js';

export class MetricsRegistry {
  private readonly httpRequests = new Map<string, number>();
  private readonly alertNotifications = new Map<string, number>();

  recordHttpRequest(method: string, route: string, status: number): void {
    const normRoute = route
      .replace(/\/api\/memories\/(?!note$|clear-all$)[^/]+/, '/api/memories/:id')
      .replace(/\/api\/chat\/sessions\/[^/]+/, '/api/chat/sessions/:id')
      .replace(/\/api\/sync\/runs\/[^/]+\/stop/, '/api/sync/runs/:id/stop')
      .replace(/\/api\/sync\/runs\/[^/]+/, '/api/sync/runs/:id')
      .replace(/\/api\/alerts\/(?!report$|resolve-all$|resolved$|channels$)[^/]+\/notify/, '/api/alerts/:id/notify')
      .replace(/\/api\/alerts\/(?!report$|resolve-all$|resolved$|channels$)[^/]+/, '/api/alerts/:id')
      .replace(/\/api\/edge\/nodes\/[^/]+/, '/api/edge/nodes/:nodeId');

    const key = `${method.toUpperCase()}|${normRoute}|${status}`;
    this.httpRequests.set(key, (this.httpRequests.get(key) ?? 0) + 1);
  }

  recordAlertNotification(channelType: string, ok: boolean): void {
    const key = `${channelType}|${ok ? 'ok' : 'error'}`;
    this.alertNotifications.set(key, (this.alertNotifications.get(key) ?? 0) + 1);
  }

  getHttpRequests(): Array<{ method: string; route: string; status: string; count: number }> {
    const out: Array<{ method: string; route: string; status: string; count: number }> = [];
    for (const [key, count] of this.httpRequests) {
      const [method, route, status] = key.split('|');
      out.push({ method, route, status, count });
    }
    return out;
  }

  getAlertNotifications(): Array<{ channelType: string; status: string; count: number }> {
    const out: Array<{ channelType: string; status: string; count: number }> = [];
    for (const [key, count] of this.alertNotifications) {
      const [channelType, status] = key.split('|');
      out.push({ channelType, status, count });
    }
    return out;
  }
}

function esc(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function labels(map: Record<string, string>): string {
  const parts = Object.entries(map).map(([k, v]) => `${k}="${esc(v)}"`);
  return parts.length > 0 ? `{${parts.join(',')}}` : '';
}

export function renderPrometheusMetrics(
  repo: RecallRepository,
  edgeGateway: EdgeGateway,
  coordinator: SyncCoordinator,
  metrics: MetricsRegistry,
  version = '0.1.0',
): string {
  const lines: string[] = [];
  const pushHeader = (name: string, help: string, type: 'gauge' | 'counter') => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} ${type}`);
  };

  const stats = repo.getStats();
  const mem = process.memoryUsage();
  const knownNodes = repo.listKnownEdgeNodes();
  const connectedNodes = edgeGateway.getConnectedNodes();
  const activeCounts = coordinator.getActiveCounts();

  pushHeader('recall_up', 'Whether Recall server is healthy and serving requests.', 'gauge');
  lines.push('recall_up 1');

  pushHeader('recall_build_info', 'Recall build metadata.', 'gauge');
  lines.push(`recall_build_info${labels({ version })} 1`);

  pushHeader('recall_process_uptime_seconds', 'Process uptime in seconds.', 'gauge');
  lines.push(`recall_process_uptime_seconds ${process.uptime().toFixed(2)}`);

  pushHeader('recall_process_resident_memory_bytes', 'Resident memory size in bytes.', 'gauge');
  lines.push(`recall_process_resident_memory_bytes ${mem.rss}`);

  pushHeader('recall_process_heap_used_bytes', 'V8 heap used size in bytes.', 'gauge');
  lines.push(`recall_process_heap_used_bytes ${mem.heapUsed}`);

  pushHeader('recall_memories_total', 'Total memories grouped by source and platform.', 'gauge');
  const spCounts = repo.getMemoryCountsBySourceAndPlatform();
  for (const row of spCounts) {
    lines.push(
      `recall_memories_total${labels({ source: row.source, platform: row.platform })} ${row.count}`,
    );
  }

  pushHeader('recall_memories_embedded_total', 'Total memories with vector embeddings.', 'gauge');
  lines.push(`recall_memories_embedded_total ${stats.embeddedCount}`);

  pushHeader('recall_memories_pending_enrichment', 'Memories waiting for AI enrichment.', 'gauge');
  lines.push(`recall_memories_pending_enrichment ${stats.pendingEnrichment}`);

  pushHeader('recall_edge_nodes_connected', 'Currently connected Edge nodes.', 'gauge');
  lines.push(`recall_edge_nodes_connected ${connectedNodes.length}`);

  pushHeader('recall_edge_node_online', 'Known Edge node online state (1=online, 0=offline).', 'gauge');
  for (const node of knownNodes) {
    lines.push(
      `recall_edge_node_online${labels({ node_id: node.nodeId, node_name: node.name })} ${node.status === 'online' ? 1 : 0}`,
    );
  }

  pushHeader(
    'recall_edge_node_auth_valid',
    'Known Edge node auth state (1=valid, 0=invalid, -1=unknown).',
    'gauge',
  );
  for (const node of knownNodes) {
    const val = node.authStatus === 'valid' ? 1 : node.authStatus === 'invalid' ? 0 : -1;
    lines.push(
      `recall_edge_node_auth_valid${labels({ node_id: node.nodeId, node_name: node.name })} ${val}`,
    );
  }

  pushHeader(
    'recall_edge_node_last_seen_timestamp_seconds',
    'Unix timestamp when the Edge node was last seen.',
    'gauge',
  );
  for (const node of knownNodes) {
    const ms = Date.parse(node.lastSeenAt);
    const sec = Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
    lines.push(
      `recall_edge_node_last_seen_timestamp_seconds${labels({ node_id: node.nodeId, node_name: node.name })} ${sec}`,
    );
  }

  const syncMetrics = repo.getSyncRunMetrics();
  pushHeader('recall_sync_runs_total', 'Total sync runs by connector and status.', 'counter');
  for (const row of syncMetrics.counts) {
    lines.push(
      `recall_sync_runs_total${labels({ connector: row.connector, status: row.status })} ${row.count}`,
    );
  }

  pushHeader(
    'recall_sync_last_success_timestamp_seconds',
    'Unix timestamp of the last successful sync per connector.',
    'gauge',
  );
  for (const row of syncMetrics.lastSuccess) {
    const ms = Date.parse(row.finishedAt);
    const sec = Number.isNaN(ms) ? 0 : Math.floor(ms / 1000);
    lines.push(`recall_sync_last_success_timestamp_seconds${labels({ connector: row.connector })} ${sec}`);
  }

  pushHeader(
    'recall_sync_last_duration_seconds',
    'Duration in seconds of the latest completed sync per connector.',
    'gauge',
  );
  for (const row of syncMetrics.lastDuration) {
    lines.push(
      `recall_sync_last_duration_seconds${labels({ connector: row.connector })} ${row.durationSeconds.toFixed(3)}`,
    );
  }

  pushHeader('recall_sync_active_runs', 'Currently running sync runs per connector.', 'gauge');
  for (const [connector, counts] of Object.entries(activeCounts)) {
    lines.push(`recall_sync_active_runs${labels({ connector })} ${counts.active}`);
  }

  pushHeader('recall_sync_queued_runs', 'Currently queued sync runs per connector.', 'gauge');
  for (const [connector, counts] of Object.entries(activeCounts)) {
    lines.push(`recall_sync_queued_runs${labels({ connector })} ${counts.queued}`);
  }

  const alertMetrics = repo.getAlertMetrics();
  pushHeader('recall_alerts_open_total', 'Currently open alerts by severity and event.', 'gauge');
  for (const row of alertMetrics.open) {
    lines.push(
      `recall_alerts_open_total${labels({ severity: row.severity, event_name: row.eventName })} ${row.count}`,
    );
  }

  pushHeader(
    'recall_alerts_occurrences_total',
    'Total alert occurrences by severity and event.',
    'counter',
  );
  for (const row of alertMetrics.occurrences) {
    lines.push(
      `recall_alerts_occurrences_total${labels({ severity: row.severity, event_name: row.eventName })} ${row.count}`,
    );
  }

  pushHeader(
    'recall_alert_notifications_sent_total',
    'Total external alert notifications attempted by channel type and status.',
    'counter',
  );
  for (const row of metrics.getAlertNotifications()) {
    lines.push(
      `recall_alert_notifications_sent_total${labels({ channel_type: row.channelType, status: row.status })} ${row.count}`,
    );
  }

  pushHeader('recall_http_requests_total', 'Total HTTP requests served by method, route, and status.', 'counter');
  for (const row of metrics.getHttpRequests()) {
    lines.push(
      `recall_http_requests_total${labels({ method: row.method, route: row.route, status: row.status })} ${row.count}`,
    );
  }

  return `${lines.join('\n')}\n`;
}
