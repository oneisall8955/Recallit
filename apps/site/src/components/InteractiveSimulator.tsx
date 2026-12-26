import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Bell,
  Bot,
  CheckCircle2,
  Clock,
  Globe,
  Heart,
  Layers,
  Loader2,
  MessageSquare,
  Monitor,
  PenLine,
  Radio,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  Sparkles,
  Star,
  Bookmark,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  DEMO_CHAT_SCRIPTS,
  generateDemoBuckets,
  INCOMING_EDGE_SYNC_MEMORIES,
  INITIAL_ALERTS,
  INITIAL_MEMORIES,
  SEARCH_QUICK_TERMS,
  type DemoAlert,
  type DemoChatScript,
  type DemoMemory,
  type DemoPlatform,
} from './demoData';
import { MiniHeatmap } from './MiniHeatmap';

interface InteractiveSimulatorProps {
  dark: boolean;
}

type LayoutMode = 'dual' | 'hub' | 'edge';
type HubTab = 'timeline' | 'search' | 'chat' | 'alerts';
type EdgeEdition = 'desktop' | 'standalone';

interface LogLine {
  id: number;
  time: string;
  tag: 'HUB' | 'EDGE' | 'SYNC' | 'WARN' | 'ERROR';
  text: string;
}

function nowHHmmss(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function PlatformIcon({ mem }: { mem: DemoMemory }) {
  if (mem.platform === 'github') return <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />;
  if (mem.action === 'thanked') return <Heart className="h-3.5 w-3.5 text-rose-500 fill-rose-500" />;
  if (mem.action === 'replied') return <MessageSquare className="h-3.5 w-3.5 text-emerald-500" />;
  if (mem.action === 'favorited') return <Bookmark className="h-3.5 w-3.5 text-sky-500 fill-sky-500" />;
  if (mem.platform === 'note') return <PenLine className="h-3.5 w-3.5 text-indigo-500" />;
  if (mem.platform === 'agent_chat') return <Bot className="h-3.5 w-3.5 text-teal-500" />;
  return <Layers className="h-3.5 w-3.5 text-stone-500" />;
}

function platformBadge(platform: DemoPlatform): { label: string; cls: string } {
  switch (platform) {
    case 'github':
      return {
        label: 'GitHub',
        cls: 'bg-amber-50 text-amber-800 border-amber-200/80 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/25',
      };
    case 'v2ex':
      return {
        label: 'V2EX',
        cls: 'bg-sky-50 text-sky-800 border-sky-200/80 dark:bg-sky-500/12 dark:text-sky-300 dark:border-sky-500/25',
      };
    case 'note':
      return {
        label: '随手记',
        cls: 'bg-indigo-50 text-indigo-800 border-indigo-200/80 dark:bg-indigo-500/12 dark:text-indigo-300 dark:border-indigo-500/25',
      };
    case 'agent_chat':
      return {
        label: 'Agent',
        cls: 'bg-teal-50 text-teal-800 border-teal-200/80 dark:bg-teal-500/12 dark:text-teal-300 dark:border-teal-500/25',
      };
  }
}

export function InteractiveSimulator({ dark }: InteractiveSimulatorProps) {
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('dual');
  const [hubTab, setHubTab] = useState<HubTab>('timeline');
  const [edgeEdition, setEdgeEdition] = useState<EdgeEdition>('desktop');

  // Shared live simulator state
  const [memories, setMemories] = useState<DemoMemory[]>(INITIAL_MEMORIES);
  const [buckets, setBuckets] = useState(() => generateDemoBuckets(365));
  const [alerts, setAlerts] = useState<DemoAlert[]>(INITIAL_ALERTS);
  const [edgeOnline, setEdgeOnline] = useState(true);
  const [authValid, setAuthValid] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [hasSyncedOnce, setHasSyncedOnce] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<'interval' | 'cron'>('interval');
  const [syncCount, setSyncCount] = useState(0);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');

  // AI chat simulation state
  const [activeScript, setActiveScript] = useState<DemoChatScript | null>(DEMO_CHAT_SCRIPTS[0]);
  const [chatPhase, setChatPhase] = useState<'idle' | 'tools' | 'answering' | 'done'>('done');
  const [visibleSteps, setVisibleSteps] = useState<number>(2);
  const [visibleParas, setVisibleParas] = useState<number>(2);
  const chatTimerRef = useRef<number[]>([]);

  // Live Edge log stream
  const [logs, setLogs] = useState<LogLine[]>([
    { id: 1, time: '14:20:01', tag: 'HUB', text: 'Recall Hub 已启动：http://127.0.0.1:3456 (SQLite FTS5 + 向量)' },
    { id: 2, time: '14:20:02', tag: 'EDGE', text: 'Hub 位于本地/局域网，WebSocket 已直连（绕过代理）' },
    { id: 3, time: '14:20:02', tag: 'EDGE', text: '已自动配对本机 Hub · capabilities: ["v2ex"]' },
    { id: 4, time: '14:20:04', tag: 'SYNC', text: 'V2EX 授权有效：Cookie 已登录 (@demo_user)' },
  ]);
  const logSeqRef = useRef(5);
  const logEndRef = useRef<HTMLDivElement>(null);

  const pushLog = (tag: LogLine['tag'], text: string) => {
    const id = logSeqRef.current++;
    setLogs((prev) => [...prev.slice(-14), { id, time: nowHHmmss(), tag, text }]);
  };

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [logs]);

  useEffect(() => {
    return () => {
      chatTimerRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  const openAlertsCount = useMemo(
    () => alerts.filter((a) => a.status === 'open').length,
    [alerts]
  );

  // Simulated totals matching rich production feel
  const totalMemoriesDisplay = 259 + memories.length;
  const embeddedDisplay = 256 + memories.length;

  // Trigger simulated Edge -> Hub V2EX sync
  const handleTriggerSync = () => {
    if (syncing) return;
    if (!edgeOnline) {
      pushLog('ERROR', '无法同步：边缘节点已离线，请先重新连接');
      return;
    }
    if (!authValid) {
      pushLog('WARN', 'Cookie 已失效，正在向 Hub 上报 edge_auth_expired 告警…');
      setHubTab('alerts');
      return;
    }

    setSyncing(true);
    pushLog('SYNC', 'Hub 下发 sync_command (connector=v2ex, mode=incremental, cursor=saved)');
    window.setTimeout(() => {
      pushLog('SYNC', '正在抓取 /my/topics、/member/demo_user/replies、/balance 谢意记录…');
    }, 450);

    window.setTimeout(() => {
      const round = syncCount + 1;
      setSyncCount(round);
      const batch = hasSyncedOnce
        ? [
            {
              ...INCOMING_EDGE_SYNC_MEMORIES[round % INCOMING_EDGE_SYNC_MEMORIES.length],
              id: `edge-sync-${Date.now()}`,
              time: '刚刚',
              isNew: true,
            },
          ]
        : INCOMING_EDGE_SYNC_MEMORIES.map((m) => ({
            ...m,
            id: `${m.id}-${Date.now()}`,
            isNew: true,
          }));

      setHasSyncedOnce(true);
      setMemories((prev) => [...batch, ...prev.map((m) => ({ ...m, isNew: false }))]);
      setBuckets((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last) next[next.length - 1] = { ...last, count: last.count + batch.length };
        return next;
      });
      pushLog(
        'SYNC',
        `同步完成：经 /ws/edge 写入 +${batch.length} 条记录（幂等去重已生效）`
      );
      setSyncing(false);
    }, 1350);
  };

  // Toggle Edge online/offline simulation
  const handleToggleOffline = () => {
    if (edgeOnline) {
      setEdgeOnline(false);
      pushLog('WARN', 'WebSocket 已断开 (模拟网络抖动 / 电脑休眠)');
      pushLog('HUB', '超过离线宽限时间，触发 edge_node_offline 告警并推送 Webhook');
      setAlerts((prev) => {
        const exists = prev.find((a) => a.eventName === 'edge_node_offline' && a.status === 'open');
        if (exists) return prev;
        const offlineAlert: DemoAlert = {
          id: `al-off-${Date.now()}`,
          eventName: 'edge_node_offline',
          severity: 'error',
          status: 'open',
          source: 'edge_gateway',
          title: '边缘节点 desktop-edge 已离线',
          detail: '超过宽限时间 60s 未收到心跳；请检查家庭电脑或 RecallEdge.exe 是否运行。',
          time: '刚刚',
          occurrences: 1,
          receipts: [
            { name: 'Gotify', ok: true },
            { name: '飞书机器人', ok: true },
          ],
        };
        return [offlineAlert, ...prev];
      });
      setHubTab('alerts');
    } else {
      setEdgeOnline(true);
      pushLog('EDGE', 'WebSocket 重新连接成功，发送 heartbeat_ack');
      pushLog('HUB', '检测到节点恢复在线，已自动解决 edge_node_offline 告警');
      setAlerts((prev) =>
        prev.map((a) =>
          a.eventName === 'edge_node_offline' && a.status === 'open'
            ? { ...a, status: 'resolved' }
            : a
        )
      );
    }
  };

  // Toggle Cookie expired simulation
  const handleToggleCookieExpired = () => {
    if (authValid) {
      setAuthValid(false);
      pushLog('ERROR', '检测到 V2EX Cookie 已失效 (HTTP 302 -> /signin)');
      pushLog('EDGE', '已上报 edge_auth_expired 告警至 Hub');
      setAlerts((prev) => [
        {
          id: `al-auth-${Date.now()}`,
          eventName: 'edge_auth_expired',
          severity: 'warning',
          status: 'open',
          source: 'edge_desktop',
          title: 'V2EX Web 会话已过期，需要重新登录',
          detail: 'Cookie A2 校验返回未登录状态；请在 RecallEdge.exe 中重新登录或从剪贴板导入 cURL。',
          time: '刚刚',
          occurrences: 1,
          receipts: [{ name: 'Gotify', ok: true }],
        },
        ...prev,
      ]);
      setHubTab('alerts');
    } else {
      setAuthValid(true);
      pushLog('SYNC', 'V2EX Cookie 已重新导入并验证通过 (@demo_user)');
      pushLog('HUB', '收到 authValid=true，已自动恢复 edge_auth_expired 告警');
      setAlerts((prev) =>
        prev.map((a) =>
          a.eventName === 'edge_auth_expired' && a.status === 'open'
            ? { ...a, status: 'resolved' }
            : a
        )
      );
    }
  };

  // Client-side hybrid search scoring simulation
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = memories.map((m, idx) => {
      if (!q) {
        return { mem: m, score: 0.9 - idx * 0.04, reason: '近期记忆', lex: 0, vec: 0.65 };
      }
      const titleHit = m.title.toLowerCase().includes(q);
      const traceHit = (m.myTrace ?? '').toLowerCase().includes(q) || (m.counterpart ?? '').toLowerCase().includes(q);
      const tagHit = m.tags.some((t) => t.toLowerCase().includes(q));
      const sumHit = m.summary.toLowerCase().includes(q);
      const semanticFallback =
        (q.includes('蜜罐') && (m.title.includes('ArtexPot') || m.summary.includes('蜜罐'))) ||
        (q.includes('rust') && m.language === 'Rust') ||
        (q.includes('sqlite') && m.summary.toLowerCase().includes('sqlite'));

      let score = 0;
      let reason = '';
      if (traceHit) {
        score += 0.92;
        reason = '命中互动痕迹';
      } else if (titleHit) {
        score += 0.89;
        reason = '标题精准命中';
      } else if (tagHit) {
        score += 0.78;
        reason = '标签命中';
      } else if (sumHit) {
        score += 0.72;
        reason = '摘要命中';
      } else if (semanticFallback) {
        score += 0.66;
        reason = 'AI 语义高相关';
      }
      const lex = titleHit || traceHit || tagHit || sumHit ? 1 : 0;
      const vec = Math.min(0.96, Math.max(0.42, score * 0.95));
      return { mem: m, score, reason, lex, vec };
    });

    return list
      .filter((r) => (q ? r.score > 0 : true))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);
  }, [memories, searchQuery]);

  // Run scripted AI chat streaming simulation
  const runChatScript = (script: DemoChatScript) => {
    chatTimerRef.current.forEach((t) => window.clearTimeout(t));
    chatTimerRef.current = [];
    setActiveScript(script);
    setChatPhase('tools');
    setVisibleSteps(0);
    setVisibleParas(0);

    script.toolSteps.forEach((_, idx) => {
      const t = window.setTimeout(() => setVisibleSteps(idx + 1), 380 * (idx + 1));
      chatTimerRef.current.push(t);
    });

    const ansStart = 380 * script.toolSteps.length + 320;
    chatTimerRef.current.push(window.setTimeout(() => setChatPhase('answering'), ansStart));

    script.answer.forEach((_, idx) => {
      const t = window.setTimeout(
        () => setVisibleParas(idx + 1),
        ansStart + 350 * (idx + 1)
      );
      chatTimerRef.current.push(t);
    });

    chatTimerRef.current.push(
      window.setTimeout(
        () => setChatPhase('done'),
        ansStart + 350 * script.answer.length + 180
      )
    );
  };

  const livePrometheus = `# HELP recall_up Whether Recall Hub is healthy
recall_up 1
recall_memories_total{platform="github"} ${142}
recall_memories_total{platform="v2ex"} ${88 + syncCount * (hasSyncedOnce ? 1 : 0)}
recall_edge_node_online{node="desktop-edge"} ${edgeOnline ? 1 : 0}
recall_edge_node_auth_valid{node="desktop-edge"} ${authValid ? 1 : 0}
recall_alerts_open_total ${openAlertsCount}`;

  const webhookPreview = JSON.stringify(
    {
      title: !edgeOnline
        ? '边缘节点 desktop-edge 已离线'
        : !authValid
        ? 'V2EX Web 会话已过期'
        : 'Recall 测试告警',
      event: !edgeOnline ? 'edge_node_offline' : !authValid ? 'edge_auth_expired' : 'system_test',
      severity: !edgeOnline ? 'error' : 'warning',
      node: 'desktop-edge',
      time: new Date().toISOString().slice(0, 19).replace('T', ' '),
    },
    null,
    2
  );

  const showHub = layoutMode === 'dual' || layoutMode === 'hub';
  const showEdge = layoutMode === 'dual' || layoutMode === 'edge';

  return (
    <div id="simulator" className="scroll-mt-20 space-y-4">
      {/* Top Mode Switcher Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <div className="inline-flex flex-wrap rounded-xl border border-hairline bg-[var(--bg-surface)] p-1 gap-1 shadow-xs">
          {(
            [
              { id: 'dual', label: '双端联动（Hub + Edge）', icon: Radio },
              { id: 'hub', label: '专注 Hub 服务端', icon: Server },
              { id: 'edge', label: '专注 Edge 边缘端', icon: Monitor },
            ] as const
          ).map((opt) => {
            const Icon = opt.icon;
            const active = layoutMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setLayoutMode(opt.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                    : 'text-ink-secondary hover:text-ink hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="inline-flex items-center gap-2 text-xs text-ink-muted">
          <span
            className={`h-2 w-2 rounded-full ${
              syncing
                ? 'bg-sky-500 animate-ping'
                : edgeOnline
                ? 'bg-emerald-500'
                : 'bg-rose-500'
            }`}
          />
          <span className="font-mono text-[11.5px]">
            {syncing
              ? '/ws/edge 正在实时同步…'
              : edgeOnline
              ? '/ws/edge 长连接正常'
              : '/ws/edge 已断开 · 告警已触发'}
          </span>
        </div>
      </div>

      {/* Main Split Stage */}
      <div
        className={`grid gap-4 items-stretch ${
          layoutMode === 'dual' ? 'grid-cols-1 xl:grid-cols-[1.38fr_auto_1fr]' : 'grid-cols-1'
        }`}
      >
        {/* HUB PANE */}
        {showHub && (
          <div className="surface-card rounded-2xl overflow-hidden shadow-lg shadow-stone-900/5 dark:shadow-black/40 flex flex-col">
            {/* Browser Chrome */}
            <div className="px-4 py-2.5 border-b border-hairline bg-[var(--bg-elevated)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-rose-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
                </div>
                <div className="ml-2 rounded-md border border-hairline bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[11px] font-mono text-ink-muted truncate">
                  http://127.0.0.1:3456
                </div>
              </div>
              <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shrink-0">
                Hub · 留痕服务端
              </span>
            </div>

            {/* Mini Stats Strip */}
            <div className="grid grid-cols-4 border-b border-hairline bg-[var(--bg-canvas)]/55 divide-x divide-[var(--border-hairline)]">
              <div className="px-3 py-2 text-center">
                <p className="text-[10px] text-ink-muted">记忆总量</p>
                <p className="text-sm font-mono font-semibold text-ink tabular-nums">
                  {totalMemoriesDisplay}
                </p>
              </div>
              <div className="px-3 py-2 text-center">
                <p className="text-[10px] text-ink-muted">向量索引</p>
                <p className="text-sm font-mono font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                  {embeddedDisplay}
                </p>
              </div>
              <div className="px-3 py-2 text-center">
                <p className="text-[10px] text-ink-muted">在线节点</p>
                <p
                  className={`text-sm font-mono font-semibold tabular-nums ${
                    edgeOnline ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'
                  }`}
                >
                  {edgeOnline ? '1' : '0'}
                </p>
              </div>
              <div className="px-3 py-2 text-center">
                <p className="text-[10px] text-ink-muted">活跃告警</p>
                <p
                  className={`text-sm font-mono font-semibold tabular-nums ${
                    openAlertsCount > 0 ? 'text-rose-500' : 'text-ink'
                  }`}
                >
                  {openAlertsCount}
                </p>
              </div>
            </div>

            {/* Hub Internal Tabs */}
            <div className="px-3 pt-2.5 pb-2 border-b border-hairline flex flex-wrap gap-1 bg-[var(--bg-surface)]">
              {(
                [
                  { id: 'timeline', label: '行为时间线', icon: Clock },
                  { id: 'search', label: '混合快搜', icon: Search },
                  { id: 'chat', label: 'AI 追忆', icon: Sparkles },
                  { id: 'alerts', label: '告警 & /metrics', icon: Bell, badge: openAlertsCount },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = hubTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setHubTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--bg-subtle)] text-ink border border-hairline'
                        : 'text-ink-secondary hover:text-ink border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`h-3.5 w-3.5 ${
                        active ? 'text-amber-600 dark:text-amber-400' : 'text-ink-muted'
                      }`}
                    />
                    {tab.label}
                    {'badge' in tab && tab.badge > 0 && (
                      <span className="h-4 min-w-[16px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-mono flex items-center justify-center">
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Hub Tab Body */}
            <div className="p-4 flex-1 max-h-[490px] overflow-y-auto space-y-3 bg-[var(--bg-canvas)]/30">
              {hubTab === 'timeline' && (
                <>
                  <MiniHeatmap buckets={buckets} dark={dark} />
                  <div className="space-y-2.5">
                    {memories.slice(0, 6).map((mem) => {
                      const badge = platformBadge(mem.platform);
                      return (
                        <div
                          key={mem.id}
                          className={`surface-card rounded-xl p-3 space-y-1.5 transition-all ${
                            mem.isNew
                              ? 'border-emerald-500/50 ring-1 ring-emerald-500/20 animate-fade-up animate-glow-pulse'
                              : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <PlatformIcon mem={mem} />
                              <span className={`px-1.5 py-0.2 rounded-full border font-medium text-[10px] ${badge.cls}`}>
                                {badge.label}
                              </span>
                              <span className="text-ink-secondary font-medium truncate">
                                {mem.actionLabel}
                              </span>
                              {mem.isNew && (
                                <span className="text-[10px] font-mono px-1.5 rounded bg-emerald-500 text-white">
                                  NEW
                                </span>
                              )}
                            </div>
                            <span className="font-mono text-ink-muted shrink-0">
                              {mem.date} {mem.time}
                            </span>
                          </div>
                          <p className="text-[13px] font-semibold text-ink leading-snug">
                            {mem.title}
                          </p>
                          {mem.myTrace ? (
                            <p className="rounded-lg bg-amber-500/8 border border-amber-500/20 px-2.5 py-1.5 text-[11.5px] text-ink-secondary leading-relaxed">
                              {mem.myTrace}
                            </p>
                          ) : (
                            <p className="text-[11.5px] text-ink-secondary leading-relaxed line-clamp-2">
                              {mem.summary}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {hubTab === 'search' && (
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="h-4 w-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="输入关键词试试：蜜罐、SQLite、Rust、Greenm…"
                      className="w-full rounded-xl border border-hairline bg-[var(--bg-surface)] pl-9 pr-3 py-2 text-xs text-ink focus:outline-none focus:border-amber-500/60"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-ink-muted">快捷词：</span>
                    {SEARCH_QUICK_TERMS.map((term) => (
                      <button
                        key={term}
                        type="button"
                        onClick={() => setSearchQuery(term)}
                        className={`px-2 py-0.5 rounded-full text-[11px] border cursor-pointer transition-colors ${
                          searchQuery === term
                            ? 'bg-amber-500/15 border-amber-500/45 text-amber-800 dark:text-amber-300'
                            : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
                        }`}
                      >
                        {term}
                      </button>
                    ))}
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="text-[11px] text-ink-muted hover:text-ink ml-1 cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </div>

                  <div className="space-y-2">
                    {searchResults.length === 0 ? (
                      <p className="text-xs text-ink-muted text-center py-8">未找到匹配项，试试上方快捷词。</p>
                    ) : (
                      searchResults.map(({ mem, score, reason, lex, vec }) => {
                        const badge = platformBadge(mem.platform);
                        return (
                          <div key={mem.id} className="surface-card rounded-xl p-3 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                              <div className="flex items-center gap-1.5">
                                <span className={`px-1.5 rounded-full border font-medium ${badge.cls}`}>
                                  {badge.label}
                                </span>
                                <span className="px-1.5 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                                  {reason}
                                </span>
                              </div>
                              <span className="font-mono text-ink-muted">
                                FTS5:{lex ? 'HIT' : '—'} · Vec:{(vec * 100).toFixed(0)}% · RRF:{score.toFixed(2)}
                              </span>
                            </div>
                            <p className="text-[13px] font-semibold text-ink">{mem.title}</p>
                            <p className="text-[11.5px] text-ink-secondary line-clamp-2">
                              {mem.myTrace || mem.summary}
                            </p>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {hubTab === 'chat' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {DEMO_CHAT_SCRIPTS.map((script) => (
                      <button
                        key={script.id}
                        type="button"
                        onClick={() => runChatScript(script)}
                        className={`px-2.5 py-1 rounded-xl text-[11px] border transition-colors cursor-pointer ${
                          activeScript?.id === script.id
                            ? 'bg-stone-900 text-white border-stone-900 dark:bg-stone-100 dark:text-stone-900'
                            : 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-ink'
                        }`}
                      >
                        “{script.prompt}”
                      </button>
                    ))}
                  </div>

                  {activeScript && (
                    <div className="space-y-2.5">
                      {/* User Bubble */}
                      <div className="flex justify-end">
                        <div className="rounded-2xl rounded-tr-sm bg-stone-900 text-stone-50 dark:bg-stone-100 dark:text-stone-900 px-3.5 py-2 text-xs">
                          {activeScript.prompt}
                        </div>
                      </div>

                      {/* Tool Call Trace */}
                      <div className="space-y-1.5">
                        {activeScript.toolSteps.slice(0, visibleSteps).map((step, i) => (
                          <div
                            key={i}
                            className="rounded-lg border border-hairline bg-[var(--bg-surface)] px-3 py-1.5 text-[11px] flex flex-wrap items-center gap-2 animate-fade-up"
                          >
                            <span className="font-mono text-amber-700 dark:text-amber-400 font-semibold">
                              {step.tool}
                            </span>
                            <code className="text-[10px] font-mono text-ink-muted truncate max-w-[200px]">
                              {step.args}
                            </code>
                            <span className="text-emerald-600 dark:text-emerald-400 ml-auto text-[10.5px]">
                              {step.summary}
                            </span>
                          </div>
                        ))}
                        {chatPhase === 'tools' && (
                          <div className="inline-flex items-center gap-1.5 text-[11px] text-ink-muted px-2">
                            <Loader2 className="h-3 w-3 animate-spin text-amber-500" />
                            正在调用记忆库检索工具…
                          </div>
                        )}
                      </div>

                      {/* Answer Bubble */}
                      {visibleParas > 0 && (
                        <div className="surface-card rounded-2xl rounded-tl-sm p-3.5 space-y-2 text-[12.5px] leading-relaxed text-ink animate-fade-up">
                          {activeScript.answer.slice(0, visibleParas).map((para, idx) => (
                            <p key={idx} className="whitespace-pre-line">
                              {para.replace(/\*\*/g, '').replace(/`/g, '')}
                            </p>
                          ))}
                        </div>
                      )}

                      {/* Citations */}
                      {chatPhase === 'done' && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 animate-fade-up">
                          {activeScript.citations.map((c, idx) => {
                            const badge = platformBadge(c.platform);
                            return (
                              <div
                                key={idx}
                                className="surface-card rounded-xl px-3 py-2 flex items-start justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[10px]">
                                    <span className={`px-1.5 rounded-full border ${badge.cls}`}>
                                      {badge.label}
                                    </span>
                                    <span className="text-ink-muted font-mono">{c.date}</span>
                                  </div>
                                  <p className="text-[11.5px] font-medium text-ink truncate mt-0.5">
                                    {c.title}
                                  </p>
                                </div>
                                <span className="text-[10px] text-amber-700 dark:text-amber-400 shrink-0">
                                  {c.reason}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {hubTab === 'alerts' && (
                <div className="space-y-3">
                  {/* Alert List */}
                  <div className="space-y-2">
                    {alerts.slice(0, 4).map((a) => (
                      <div
                        key={a.id}
                        className={`surface-card rounded-xl p-3 space-y-1.5 ${
                          a.status === 'open' ? 'border-rose-500/40' : 'opacity-75'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                          <div className="flex items-center gap-1.5">
                            {a.severity === 'error' ? (
                              <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                            ) : (
                              <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                            )}
                            <code className="font-mono px-1.5 rounded bg-[var(--bg-subtle)] text-ink-secondary border border-hairline">
                              {a.eventName}
                            </code>
                            <span
                              className={`px-1.5 rounded-full border font-medium ${
                                a.status === 'open'
                                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25'
                                  : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                              }`}
                            >
                              {a.status === 'open' ? '未解决' : '已自动恢复'}
                            </span>
                          </div>
                          <span className="font-mono text-ink-muted">{a.time}</span>
                        </div>
                        <p className="text-[12.5px] font-semibold text-ink">{a.title}</p>
                        <p className="text-[11px] text-ink-secondary">{a.detail}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {a.receipts.map((r, i) => (
                            <span
                              key={i}
                              className="text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                            >
                              ✓ {r.name}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Webhook JSON + Live /metrics */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <p className="text-[10.5px] font-medium text-ink-muted flex items-center gap-1">
                        <Bell className="h-3 w-3" />
                        Webhook `${'{'}title{'}'}` 渲染预览
                      </p>
                      <pre className="rounded-xl bg-[#17181c] text-[#e8e5df] p-2.5 text-[10.5px] font-mono overflow-x-auto border border-[#282b34] leading-relaxed">
                        <code>{webhookPreview}</code>
                      </pre>
                    </div>
                    <div className="space-y-1">
                      <p className="text-[10.5px] font-medium text-ink-muted flex items-center gap-1">
                        <Activity className="h-3 w-3 text-amber-500" />
                        实时 Prometheus /metrics
                      </p>
                      <pre className="rounded-xl bg-[#17181c] text-[#a7f3d0] p-2.5 text-[10.5px] font-mono overflow-x-auto border border-[#282b34] leading-relaxed">
                        <code>{livePrometheus}</code>
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ANIMATED /ws/edge BRIDGE (Dual Mode Only) */}
        {layoutMode === 'dual' && (
          <div className="flex xl:flex-col items-center justify-center gap-2 py-1 xl:px-1">
            <div className="hidden xl:flex flex-col items-center gap-2">
              <div
                className={`relative h-20 w-1 rounded-full overflow-hidden ${
                  edgeOnline ? 'bg-emerald-500/20' : 'bg-rose-500/25'
                }`}
              >
                {edgeOnline && (
                  <span
                    className={`absolute inset-x-0 h-5 rounded-full ${
                      syncing ? 'bg-sky-400 animate-packet-down' : 'bg-emerald-500 animate-packet-down'
                    }`}
                  />
                )}
              </div>
              <div
                className={`rounded-lg border px-2 py-1 text-[10px] font-mono ${
                  edgeOnline
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                }`}
              >
                {edgeOnline ? '/ws/edge' : '已断开'}
              </div>
              <div
                className={`relative h-20 w-1 rounded-full overflow-hidden ${
                  edgeOnline ? 'bg-emerald-500/20' : 'bg-rose-500/25'
                }`}
              >
                {edgeOnline && (
                  <span
                    className={`absolute inset-x-0 h-5 rounded-full ${
                      syncing ? 'bg-amber-400 animate-packet-down' : 'bg-emerald-500/70 animate-packet-down'
                    }`}
                  />
                )}
              </div>
            </div>

            {/* Horizontal bridge on smaller screens */}
            <div className="flex xl:hidden items-center gap-2.5 w-full justify-center">
              <div
                className={`relative h-1 w-20 rounded-full overflow-hidden ${
                  edgeOnline ? 'bg-emerald-500/20' : 'bg-rose-500/25'
                }`}
              >
                {edgeOnline && (
                  <span
                    className={`absolute inset-y-0 w-5 rounded-full ${
                      syncing ? 'bg-sky-400 animate-packet-right' : 'bg-emerald-500 animate-packet-right'
                    }`}
                  />
                )}
              </div>
              <span
                className={`text-[10.5px] font-mono px-2 py-0.5 rounded-full border ${
                  edgeOnline
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-rose-500/35 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                }`}
              >
                {edgeOnline ? '⇄ /ws/edge 已连接' : '✕ /ws/edge 断开'}
              </span>
              <div
                className={`relative h-1 w-20 rounded-full overflow-hidden ${
                  edgeOnline ? 'bg-emerald-500/20' : 'bg-rose-500/25'
                }`}
              >
                {edgeOnline && (
                  <span
                    className={`absolute inset-y-0 w-5 rounded-full ${
                      syncing ? 'bg-amber-400 animate-packet-right' : 'bg-emerald-500/70 animate-packet-right'
                    }`}
                  />
                )}
              </div>
            </div>
          </div>
        )}

        {/* EDGE / DESKTOP PANE */}
        {showEdge && (
          <div className="surface-card rounded-2xl overflow-hidden shadow-lg shadow-stone-900/5 dark:shadow-black/40 flex flex-col">
            {/* Native WPF Window Header */}
            <div className="px-4 py-2.5 border-b border-hairline bg-[var(--bg-elevated)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Monitor className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="text-xs font-semibold text-ink truncate">
                  {edgeEdition === 'desktop'
                    ? 'RecallDesktop.exe · 留痕一体版'
                    : 'RecallEdge.exe · 独立边缘端'}
                </span>
              </div>
              <div className="inline-flex rounded-lg border border-hairline bg-[var(--bg-canvas)] p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setEdgeEdition('desktop')}
                  className={`px-2 py-0.5 rounded-md cursor-pointer ${
                    edgeEdition === 'desktop'
                      ? 'bg-[var(--bg-surface)] text-ink font-medium shadow-xs'
                      : 'text-ink-muted'
                  }`}
                >
                  一体版
                </button>
                <button
                  type="button"
                  onClick={() => setEdgeEdition('standalone')}
                  className={`px-2 py-0.5 rounded-md cursor-pointer ${
                    edgeEdition === 'standalone'
                      ? 'bg-[var(--bg-surface)] text-ink font-medium shadow-xs'
                      : 'text-ink-muted'
                  }`}
                >
                  独立端
                </button>
              </div>
            </div>

            <div className="p-4 flex-1 flex flex-col justify-between gap-3.5 bg-[var(--bg-canvas)]/35">
              <div className="space-y-3">
                {/* Status Badges */}
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {edgeEdition === 'desktop' && (
                    <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-emerald-700 dark:text-emerald-300 font-medium">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Hub 运行中 :3456
                    </span>
                  )}
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium ${
                      edgeOnline
                        ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        edgeOnline ? 'bg-emerald-500' : 'bg-rose-500'
                      }`}
                    />
                    Edge {edgeOnline ? '已连接' : '已掉线'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium ${
                      authValid
                        ? 'border-sky-500/25 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                        : 'border-amber-500/30 bg-amber-500/12 text-amber-800 dark:text-amber-300'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        authValid ? 'bg-sky-500' : 'bg-amber-500'
                      }`}
                    />
                    V2EX {authValid ? '@demo_user' : 'Cookie 失效'}
                  </span>
                </div>

                {/* Action Triggers */}
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={handleTriggerSync}
                    disabled={syncing}
                    className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-stone-50 dark:text-stone-900 px-3.5 py-2.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {syncing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    {syncing ? '正在通过 /ws/edge 增量同步…' : '立即同步 V2EX（增量）'}
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleToggleOffline}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
                        edgeOnline
                          ? 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-rose-600 hover:border-rose-400/50'
                          : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      {edgeOnline ? <WifiOff className="h-3.5 w-3.5" /> : <Wifi className="h-3.5 w-3.5" />}
                      {edgeOnline ? '模拟节点掉线' : '重新连接节点'}
                    </button>

                    <button
                      type="button"
                      onClick={handleToggleCookieExpired}
                      className={`inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11.5px] font-medium transition-colors cursor-pointer ${
                        authValid
                          ? 'border-hairline bg-[var(--bg-surface)] text-ink-secondary hover:text-amber-700 hover:border-amber-400/50'
                          : 'border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      }`}
                    >
                      {authValid ? (
                        <ShieldAlert className="h-3.5 w-3.5" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      {authValid ? '模拟 Cookie 失效' : '重新导入 Cookie'}
                    </button>
                  </div>
                </div>

                {/* Mini Schedule & Proxy Card */}
                <div className="rounded-xl border border-hairline bg-[var(--bg-surface)] p-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5">
                    <span className="text-ink-muted">调度：</span>
                    <button
                      type="button"
                      onClick={() => {
                        const next = scheduleMode === 'interval' ? 'cron' : 'interval';
                        setScheduleMode(next);
                        pushLog(
                          'EDGE',
                          next === 'interval'
                            ? '切换定时策略：固定间隔每 30 分钟增量同步'
                            : '切换定时策略：Cron 0 */4 * * *'
                        );
                      }}
                      className="font-mono px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25 cursor-pointer"
                    >
                      {scheduleMode === 'interval' ? '每 30 分钟' : '0 */4 * * *'}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Globe className="h-3 w-3 text-teal-500" />
                    <span className="font-mono text-ink-secondary">SOCKS5h 远程 DNS</span>
                  </div>
                </div>
              </div>

              {/* Dark Live Log Terminal */}
              <div className="rounded-xl bg-[#17181c] border border-[#282b34] p-3 h-[195px] overflow-y-auto font-mono text-[10.5px] leading-relaxed space-y-1">
                {logs.map((line) => {
                  const tagCls =
                    line.tag === 'HUB'
                      ? 'text-sky-400'
                      : line.tag === 'SYNC'
                      ? 'text-emerald-400'
                      : line.tag === 'WARN'
                      ? 'text-amber-400'
                      : line.tag === 'ERROR'
                      ? 'text-rose-400'
                      : 'text-stone-300';
                  return (
                    <div key={line.id} className="flex gap-2">
                      <span className="text-stone-500 shrink-0">{line.time}</span>
                      <span className={`${tagCls} shrink-0 w-11`}>[{line.tag}]</span>
                      <span className="text-[#e8e5df] break-words">{line.text}</span>
                    </div>
                  );
                })}
                <div ref={logEndRef} />
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
