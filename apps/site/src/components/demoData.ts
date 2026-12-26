export type DemoPlatform = 'github' | 'v2ex' | 'note' | 'agent_chat';

export interface DemoMemory {
  id: string;
  platform: DemoPlatform;
  action: 'starred' | 'favorited' | 'replied' | 'thanked' | 'noted' | 'chatted';
  actionLabel: string;
  title: string;
  summary: string;
  myTrace?: string;
  counterpart?: string;
  language?: string;
  stars?: string;
  tags: string[];
  time: string;
  date: string;
  url?: string;
  isNew?: boolean;
}

export interface DemoChatScript {
  id: string;
  prompt: string;
  toolSteps: Array<{ tool: string; args: string; summary: string }>;
  answer: string[];
  citations: Array<{ title: string; platform: DemoPlatform; date: string; reason: string }>;
}

export interface DemoAlert {
  id: string;
  eventName: string;
  severity: 'error' | 'warning' | 'info';
  status: 'open' | 'resolved';
  source: string;
  title: string;
  detail: string;
  time: string;
  occurrences: number;
  receipts: Array<{ name: string; ok: boolean }>;
}

export interface DayBucket {
  date: string;
  count: number;
}

export const INITIAL_MEMORIES: DemoMemory[] = [
  {
    id: 'm-1',
    platform: 'v2ex',
    action: 'thanked',
    actionLabel: '感谢了 @Greenm 的回复',
    counterpart: 'Greenm',
    title: '有没有轻量级开源的 SSH / HTTP 蜜罐推荐？',
    summary: '在讨论低资源消耗蜜罐部署方案的帖子里，感谢了 @Greenm 的实战推荐。',
    myTrace: '推荐看看 https://github.com/NebuSec/ArtexPot，单二进制、内存占用极低，支持实时攻击回放和告警 webhook。',
    tags: ['蜜罐', '安全', 'honeypot'],
    time: '14:28',
    date: '今天',
    url: 'https://github.com/NebuSec/ArtexPot',
  },
  {
    id: 'm-2',
    platform: 'github',
    action: 'starred',
    actionLabel: 'Star 了开源项目',
    title: 'NebuSec/ArtexPot',
    summary: '轻量级可观测开源蜜罐引擎（ArtexPot），零外部依赖，开箱即用支持 HTTP/SSH 诱捕与日志回放。',
    language: 'Go',
    stars: '2.4k',
    tags: ['honeypot', '蜜罐', 'security', 'Go'],
    time: '14:32',
    date: '今天',
    url: 'https://github.com/NebuSec/ArtexPot',
  },
  {
    id: 'm-3',
    platform: 'github',
    action: 'starred',
    actionLabel: 'Star 了开源项目',
    title: 'sqlite/sqlite-vec',
    summary: '纯 C 编写的 SQLite 向量搜索扩展，支持余弦/欧氏距离检索，无需额外启动 Qdrant 或 Milvus。',
    language: 'C',
    stars: '6.8k',
    tags: ['SQLite', 'vector', 'search', 'RAG'],
    time: '11:05',
    date: '今天',
    url: 'https://github.com/asg017/sqlite-vec',
  },
  {
    id: 'm-4',
    platform: 'note',
    action: 'noted',
    actionLabel: '记录了随手记',
    title: '混合检索调优笔记：FTS5 + RRF',
    summary: '中英文查询用 Intl.Segmenter 分词后做双引号 phrase 转义，避免 C++ 或 rust-proxy 触发语法错误；再加多词覆盖率 boost 效果提升明显。',
    tags: ['SQLite', 'FTS5', 'Rust', '随手记'],
    time: '09:41',
    date: '今天',
  },
  {
    id: 'm-5',
    platform: 'github',
    action: 'starred',
    actionLabel: 'Star 了开源项目',
    title: 'wangLinWuYing/ClipStack',
    summary: '基于 Rust 的轻量级剪贴板历史管理工具，支持全文瞬时检索与本地 SQLite 加密存储。',
    language: 'Rust',
    stars: '1.2k',
    tags: ['Rust', 'SQLite', 'efficiency'],
    time: '21:14',
    date: '昨天',
  },
  {
    id: 'm-6',
    platform: 'github',
    action: 'starred',
    actionLabel: 'Star 了开源项目',
    title: 'lusfern/v2pal',
    summary: '清爽高效的 V2EX 阅读辅助工具，支持快捷预览楼中楼回复与关键词高亮。',
    language: 'TypeScript',
    stars: '840',
    tags: ['V2EX', 'TypeScript', 'browser'],
    time: '18:03',
    date: '昨天',
  },
  {
    id: 'm-7',
    platform: 'github',
    action: 'starred',
    actionLabel: 'Star 了开源项目',
    title: 'weir9943/weir-clash',
    summary: '面向家庭 NAS 与开发机的轻量化代理分流配置工具，支持 SOCKS5h 远程 DNS 检测。',
    language: 'Rust',
    stars: '1.5k',
    tags: ['Rust', 'proxy', 'SOCKS5h'],
    time: '15:22',
    date: '昨天',
  },
  {
    id: 'm-8',
    platform: 'agent_chat',
    action: 'chatted',
    actionLabel: 'Agent 对话片段',
    counterpart: 'Claude Code',
    title: '设计 Node 24 单文件 ESM 打包与 Job Object 托管',
    summary: '讨论了用 esbuild 打包 server.mjs 以及 Windows 下通过 Win32 Job Object 确保子进程随桌面端干净退出。',
    tags: ['Node24', 'Rust', 'SQLite', 'Windows'],
    time: '10:15',
    date: '昨天',
  },
];

export const INCOMING_EDGE_SYNC_MEMORIES: DemoMemory[] = [
  {
    id: 'edge-sync-1',
    platform: 'v2ex',
    action: 'favorited',
    actionLabel: '收藏了 V2EX 主题',
    title: '分享我用 Rust + SQLite 写的零依赖内网资产巡检小工具',
    summary: '作者分享了如何利用 SQLite WAL 模式实现单文件高并发写入，内存常驻不到 18MB。',
    tags: ['Rust', 'SQLite', '自托管'],
    time: '刚刚',
    date: '今天',
    isNew: true,
  },
  {
    id: 'edge-sync-2',
    platform: 'v2ex',
    action: 'replied',
    actionLabel: '回复了 V2EX 主题',
    title: '家里 NAS 部署自托管服务，大家用什么方案做掉线告警？',
    summary: '分享了 Recall 内置的事件告警与 Prometheus /metrics 配置经验。',
    myTrace: '推荐 Gotify + 飞书双通道，配合 ${title} 和 ${detail} 模板，节点掉线超过 60s 自动推送。',
    tags: ['Gotify', 'Prometheus', 'NAS'],
    time: '刚刚',
    date: '今天',
    isNew: true,
  },
  {
    id: 'edge-sync-3',
    platform: 'v2ex',
    action: 'thanked',
    actionLabel: '感谢了 @Greenm 的回复',
    counterpart: 'Greenm',
    title: '关于 Windows SOCKS5h 代理绕过回环地址的坑',
    summary: '感谢 @Greenm 提醒 .NET 4.8 WebProxy 默认不会绕过 127.0.0.1 IP 字面量。',
    myTrace: '本地 Hub 的 WebSocket 记得显式设置 Options.Proxy = null，否则会被系统代理 25s 踢断一次。',
    tags: ['SOCKS5h', 'Windows', '代理'],
    time: '刚刚',
    date: '今天',
    isNew: true,
  },
];

export const SEARCH_QUICK_TERMS = ['蜜罐', 'SQLite', 'Rust', 'Greenm'];

export const DEMO_CHAT_SCRIPTS: DemoChatScript[] = [
  {
    id: 'honeypot',
    prompt: '之前在 V2EX 谁推荐过蜜罐项目？',
    toolSteps: [
      {
        tool: 'search_memories',
        args: '{ query: "蜜罐 honeypot V2EX", mode: "hybrid" }',
        summary: '命中 2 条高相关记忆（FTS5 + 向量 RRF 融合）',
      },
      {
        tool: 'get_memory_detail',
        args: '{ id: "m-1" }',
        summary: '读取被感谢的回复原文与外链',
      },
    ],
    answer: [
      '是 **@Greenm** 在 V2EX 主题《有没有轻量级开源的 SSH / HTTP 蜜罐推荐？》中推荐的，你当时还点过「发送谢意」❤️。',
      '推荐项目为 **NebuSec/ArtexPot**（Go 语言编写，约 2.4k Stars），特点是单二进制、内存占用极低，支持实时攻击回放和 Webhook 告警。随后你也顺手在 GitHub 上 Star 了该仓库。',
    ],
    citations: [
      {
        title: '有没有轻量级开源的 SSH / HTTP 蜜罐推荐？',
        platform: 'v2ex',
        date: '今天 14:28',
        reason: '命中互动痕迹 & @Greenm',
      },
      {
        title: 'NebuSec/ArtexPot',
        platform: 'github',
        date: '今天 14:32',
        reason: 'AI 语义高相关',
      },
    ],
  },
  {
    id: 'rust',
    prompt: '我最近 Star 过哪些 Rust 或 SQLite 工具？',
    toolSteps: [
      {
        tool: 'get_timeline_events',
        args: '{ platform: "github", limit: 10 }',
        summary: '扫描近期 GitHub Star 时间线',
      },
      {
        tool: 'search_memories',
        args: '{ query: "Rust SQLite 轻量级", mode: "hybrid" }',
        summary: '匹配到 3 个相关仓库与 1 条随手记',
      },
    ],
    answer: [
      '你近期收藏的 **Rust / SQLite** 相关项目和笔记有：',
      '1. **sqlite/sqlite-vec**（C · 6.8k Stars）— 纯 C 零依赖 SQLite 向量检索扩展。\n2. **wangLinWuYing/ClipStack**（Rust · 1.2k Stars）— 本地 SQLite 加密剪贴板历史检索工具。\n3. **weir9943/weir-clash**（Rust · 1.5k Stars）— 支持 SOCKS5h 远程 DNS 检测的代理分流工具。',
      '另外你在今天上午记录了一篇《混合检索调优笔记：FTS5 + RRF》，总结了 `Intl.Segmenter` 与多词覆盖率 boost 的实践。',
    ],
    citations: [
      {
        title: 'sqlite/sqlite-vec',
        platform: 'github',
        date: '今天 11:05',
        reason: '标题 & 标签命中',
      },
      {
        title: 'wangLinWuYing/ClipStack',
        platform: 'github',
        date: '昨天 21:14',
        reason: '语言 & 摘要命中',
      },
      {
        title: 'weir9943/weir-clash',
        platform: 'github',
        date: '昨天 15:22',
        reason: '语言命中',
      },
    ],
  },
  {
    id: 'summary',
    prompt: '总结一下我今天的记忆轨迹',
    toolSteps: [
      {
        tool: 'get_timeline_events',
        args: '{ from: "今天", granularity: "day" }',
        summary: '获取今日全平台事件聚合',
      },
    ],
    answer: [
      '今天你共留下 **4 条核心轨迹**，主要围绕 **混合检索工程** 与 **轻量安全工具**：',
      '- **上午**：记录了 FTS5 + RRF 调优随手记，并 Star 了向量扩展 `sqlite/sqlite-vec`。\n- **下午**：在 V2EX 感谢了 **@Greenm** 的蜜罐推荐，并同步 Star 了 `NebuSec/ArtexPot`。',
    ],
    citations: [
      {
        title: '混合检索调优笔记：FTS5 + RRF',
        platform: 'note',
        date: '今天 09:41',
        reason: '今日时间线',
      },
      {
        title: 'NebuSec/ArtexPot',
        platform: 'github',
        date: '今天 14:32',
        reason: '今日时间线',
      },
    ],
  },
];

export const INITIAL_ALERTS: DemoAlert[] = [
  {
    id: 'al-1',
    eventName: 'github_sync_failed',
    severity: 'warning',
    status: 'resolved',
    source: 'github',
    title: 'GitHub API 速率限制短暂触发（已自动恢复）',
    detail: 'HTTP 403 rate limit exceeded；已切换为增量游标断点，下次定时任务自动补齐。',
    time: '昨天 23:10',
    occurrences: 1,
    receipts: [
      { name: 'Gotify', ok: true },
      { name: '飞书机器人', ok: true },
    ],
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function generateDemoBuckets(days = 365): DayBucket[] {
  const result: DayBucket[] = [];
  const today = new Date();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(base);
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

    // Deterministic organic activity pattern
    const seed = (d.getFullYear() * 372 + (d.getMonth() + 1) * 31 + d.getDate() * 17) % 97;
    const weekday = d.getDay();
    const isWeekend = weekday === 0 || weekday === 6;
    const wave = Math.sin((days - i) * 0.17) + Math.cos((days - i) * 0.05) * 0.6;

    let count = 0;
    if (i === 0) {
      count = 5;
    } else if (i === 1) {
      count = 4;
    } else if (seed + wave * 18 > (isWeekend ? 44 : 36)) {
      const intensity = ((seed * 13) % 100) / 100;
      if (intensity > 0.88) count = 8 + (seed % 5);
      else if (intensity > 0.65) count = 4 + (seed % 4);
      else if (intensity > 0.35) count = 2 + (seed % 2);
      else count = 1;
    }

    result.push({ date: key, count });
  }
  return result;
}
