import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bell,
  Box,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  Layers,
  Monitor,
  Moon,
  Puzzle,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
} from 'lucide-react';
import { InteractiveSimulator } from './components/InteractiveSimulator';

const REPO_URL = 'https://github.com/oneisall8955/Recallit';
const RELEASES_URL = `${REPO_URL}/releases`;
const DOCKER_CMD = `docker run -d --name recall --restart unless-stopped -p 3456:3456 -e DATA_DIR=/data -v ./data:/data ghcr.io/oneisall8955/recallit:latest`;

function BrandMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className="shrink-0">
      <rect width="64" height="64" rx="16" className="fill-stone-900 dark:fill-stone-100" />
      <path
        d="M20 18v28"
        strokeWidth="3.5"
        strokeLinecap="round"
        className="stroke-stone-400/60 dark:stroke-stone-500/60"
      />
      <circle cx="20" cy="21" r="4.6" fill="#f59e0b" />
      <circle cx="20" cy="34" r="3.6" fill="#10b981" />
      <circle cx="20" cy="45" r="3.6" fill="#f43f5e" />
      <path
        d="M30 21h15M30 34h12M30 45h9"
        strokeWidth="3.5"
        strokeLinecap="round"
        className="stroke-[#f5f2eb] dark:stroke-stone-900"
      />
    </svg>
  );
}

function CopyCmdButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-white/15 bg-white/10 hover:bg-white/15 text-stone-100 text-[11px] font-medium cursor-pointer transition-colors shrink-0"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? '已复制' : '复制命令'}
    </button>
  );
}

const FEATURES = [
  {
    icon: Box,
    accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/12 border-amber-500/20',
    title: '2D & 3D 贡献热力图',
    desc: 'GitHub 风格 53 周网格与纯 SVG 3D 等距天际线一键切换，4 套配色自动适配浅/深主题，点击单日直达当日明细。',
  },
  {
    icon: Search,
    accent: 'text-sky-600 dark:text-sky-400 bg-sky-500/12 border-sky-500/20',
    title: '中英混合快搜 (FTS5 + 向量)',
    desc: 'Node 24 内置 Intl.Segmenter 分词、FTS5 标点安全转义、归一化余弦相似度 RRF 融合排序与多词覆盖率加权。',
  },
  {
    icon: Sparkles,
    accent: 'text-indigo-600 dark:text-indigo-400 bg-indigo-500/12 border-indigo-500/20',
    title: 'AI 追忆对话（多轮工具调用）',
    desc: '流式 SSE 跨轮次记忆上下文，自动调用检索与时间线工具，支持引用卡片溯源与 Chat / Embedding 供应商分离（含 Ollama）。',
  },
  {
    icon: Clock,
    accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/12 border-emerald-500/20',
    title: '固定间隔 & Cron 双模式调度',
    desc: '支持「每 15 / 30 分钟」固定间隔或 Cron 表达式热重载，单飞防重 + 排队等待 + 随时中断，完整记录每次增改明细。',
  },
  {
    icon: ShieldCheck,
    accent: 'text-teal-600 dark:text-teal-400 bg-teal-500/12 border-teal-500/20',
    title: '多端幂等防重与单调合并',
    desc: '浏览器扩展、RecallEdge.exe、RecallDesktop.exe 与 Hub 写入同一数据库自动去重，永久保留个人 Markdown 批注与 README。',
  },
  {
    icon: Bell,
    accent: 'text-rose-600 dark:text-rose-400 bg-rose-500/12 border-rose-500/20',
    title: '事件告警与 Prometheus /metrics',
    desc: '边缘节点掉线、授权失效、同步报错统一告警与自动恢复；内置 Gotify / 飞书 / 钉钉 / 自定义 GET & POST ${placeholder} 推送。',
  },
];

export default function App() {
  const [dark, setDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
  }, [dark]);

  const toggleTheme = () => {
    setDark((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('recall-site-theme', next ? 'dark' : 'light');
      } catch {
        // ignore
      }
      return next;
    });
  };

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-ink">
      {/* Sticky Editorial Navbar */}
      <header className="sticky top-0 z-40 border-b border-hairline bg-[var(--bg-canvas)]/88 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-15 flex items-center justify-between gap-4">
          <a href="#" className="flex items-center gap-2.5 shrink-0">
            <BrandMark size={28} />
            <div className="flex items-baseline gap-1.5">
              <span className="text-[15px] font-semibold tracking-tight text-ink">Recall</span>
              <span className="text-xs text-ink-muted">留痕</span>
            </div>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-[13px] text-ink-secondary">
            <a href="#simulator" className="hover:text-ink transition-colors">
              实时演示
            </a>
            <a href="#architecture" className="hover:text-ink transition-colors">
              架构分工
            </a>
            <a href="#features" className="hover:text-ink transition-colors">
              核心能力
            </a>
            <a href="#download" className="hover:text-ink transition-colors">
              下载部署
            </a>
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={dark ? '切换到浅色模式' : '切换到深色模式'}
              className="h-8 w-8 rounded-lg border border-hairline bg-[var(--bg-surface)] flex items-center justify-center text-ink-secondary hover:text-ink cursor-pointer"
            >
              {dark ? <Sun className="h-4 w-4 text-amber-400" /> : <Moon className="h-4 w-4" />}
            </button>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hairline bg-[var(--bg-surface)] text-xs font-medium text-ink-secondary hover:text-ink transition-colors"
            >
              <GitBranch className="h-3.5 w-3.5" />
              GitHub
            </a>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 text-xs font-medium hover:opacity-90 transition-opacity"
            >
              <Download className="h-3.5 w-3.5" />
              下载发行版
            </a>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="relative hero-grid-bg border-b border-hairline">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-14 pb-12 sm:pt-20 sm:pb-16 text-center space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-hairline bg-[var(--bg-surface)] px-3.5 py-1 text-xs text-ink-secondary shadow-xs">
            <span className="h-2 w-2 rounded-full bg-amber-500" />
            <span>自托管 · 单进程 SQLite (Node 24) · 多架构 Docker · Windows 一体版</span>
          </div>

          <h1 className="text-4xl sm:text-5xl lg:text-[56px] font-semibold tracking-tight leading-[1.12] text-ink max-w-4xl mx-auto">
            把散落各处的数字痕迹，
            <br className="hidden sm:inline" />
            织成一条<span className="text-amber-600 dark:text-amber-400">随时可追忆</span>的时间线
          </h1>

          <p className="text-[15px] sm:text-base text-ink-secondary max-w-2xl mx-auto leading-relaxed">
            Recall（留痕）将你的 GitHub Stars、V2EX 收藏/回复/发送谢意、Markdown 随手记与 Agent 对话统一沉淀在本地 SQLite 中。
            支持 2D/3D 热力图、混合语义快搜、AI 追忆对话、边缘代理协同与 Prometheus 告警监控。
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <a
              href="#simulator"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 text-sm font-medium shadow-sm transition-colors"
            >
              体验实时模拟
              <ArrowRight className="h-4 w-4" />
            </a>
            <a
              href="#download"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-hairline bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-ink text-sm font-medium transition-colors"
            >
              <Download className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              下载 Windows 一体版
            </a>
            <a
              href="#docker-deploy"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-hairline bg-[var(--bg-surface)] hover:border-[var(--border-strong)] text-ink-secondary hover:text-ink text-sm font-medium transition-colors"
            >
              <Terminal className="h-4 w-4 text-emerald-500" />
              Docker 一键部署
            </a>
          </div>
        </div>
      </section>

      {/* Centerpiece Interactive Hub <-> Edge Simulator */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 py-12 sm:py-16 space-y-5">
        <div className="text-center space-y-1.5 max-w-2xl mx-auto">
          <p className="text-xs font-mono font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Interactive Live Preview
          </p>
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
            双端联动交互模拟器
          </h2>
          <p className="text-sm text-ink-secondary">
            点击右侧边缘端「立即同步 V2EX」「模拟节点掉线」或「模拟 Cookie 失效」，实时观察左侧 Hub 时间线、热力图、告警中心与 Prometheus 指标的变化。
          </p>
        </div>

        <InteractiveSimulator dark={dark} />
      </section>

      {/* Architecture Comparison: Hub vs Edge */}
      <section id="architecture" className="scroll-mt-16 border-y border-hairline bg-[var(--bg-elevated)]/60 py-14 sm:py-18">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-1.5 max-w-2xl mx-auto">
            <p className="text-xs font-mono font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Architecture
            </p>
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
              Hub 服务端 × Edge 边缘端，自由组合
            </h2>
            <p className="text-sm text-ink-secondary">
              个人电脑单机开箱即用，也可在 NAS / 云服务器部署 Hub 后，让家里 Windows 或浏览器插件作为边缘节点代为抓取。
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="surface-card rounded-2xl p-6 space-y-4">
              <div className="flex items-center gap-3">
                <span className="h-10 w-10 rounded-xl bg-amber-500/12 border border-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                  <Server className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-ink">Recall Hub（服务端）</h3>
                  <p className="text-xs text-ink-muted">Node 24 · Hono · 单文件 SQLite · 端口 3456</p>
                </div>
              </div>
              <ul className="space-y-2 text-sm text-ink-secondary leading-relaxed">
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>持久化存储全部记忆、FTS5 全文索引、向量索引与同步游标。</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>提供 Web UI、混合快搜 API、流式 AI 追忆对话与开放事件写入接口。</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>内置固定间隔/Cron 调度器、单飞排队控制、事件告警中心与 `/metrics`。</span>
                </li>
              </ul>
            </div>

            <div className="surface-card rounded-2xl p-6 space-y-4">
              <div className="flex items-center gap-3">
                <span className="h-10 w-10 rounded-xl bg-sky-500/12 border border-sky-500/20 text-sky-600 dark:text-sky-400 flex items-center justify-center">
                  <Monitor className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-ink">Recall Edge（边缘采集端）</h3>
                  <p className="text-xs text-ink-muted">原生 WPF GUI / Chrome·Edge 扩展 / CLI</p>
                </div>
              </div>
              <ul className="space-y-2 text-sm text-ink-secondary leading-relaxed">
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>通过加密或内网 `/ws/edge` 主动连接 Hub，无需给家里电脑开公网端口。</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>内置账号密码 + 验证码 + 2FA 登录、剪贴板 cURL 智能导入与独立 SOCKS5h 代理。</span>
                </li>
                <li className="flex items-start gap-2">
                  <Check className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <span>故障与 Cookie 失效实时上报 Hub，触发 Gotify / 飞书 / 钉钉通知，重连自动恢复。</span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>

      {/* Six Core Features Bento Grid */}
      <section id="features" className="scroll-mt-16 max-w-6xl mx-auto px-4 sm:px-6 py-14 sm:py-18 space-y-8">
        <div className="text-center space-y-1.5 max-w-2xl mx-auto">
          <p className="text-xs font-mono font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Capabilities
          </p>
          <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
            六大核心能力
          </h2>
          <p className="text-sm text-ink-secondary">
            从零碎捕捉到语义回忆，再到稳定运维告警，打造真正能长期陪伴的个人记忆底座。
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {FEATURES.map((f) => {
            const Icon = f.icon;
            return (
              <div
                key={f.title}
                className="surface-card rounded-2xl p-5 space-y-3 hover:border-[var(--border-strong)] transition-colors"
              >
                <span
                  className={`h-9 w-9 rounded-xl border flex items-center justify-center ${f.accent}`}
                >
                  <Icon className="h-4.5 w-4.5" />
                </span>
                <h3 className="text-[15px] font-semibold text-ink">{f.title}</h3>
                <p className="text-[13px] text-ink-secondary leading-relaxed">{f.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Download & Deployment Section */}
      <section
        id="download"
        className="scroll-mt-16 border-t border-hairline bg-[var(--bg-elevated)]/60 py-14 sm:py-18"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="text-center space-y-1.5 max-w-2xl mx-auto">
            <p className="text-xs font-mono font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Download & Deploy
            </p>
            <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
              开箱即用下载与部署
            </h2>
            <p className="text-sm text-ink-secondary">
              全部发行产物由 GitHub Actions 自动构建并附带 SHA256SUMS.txt 校验文件。
            </p>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* Windows All-in-One */}
            <div className="surface-card rounded-2xl p-6 space-y-4 border-amber-500/40 ring-1 ring-amber-500/15 flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400">
                  <Monitor className="h-4 w-4" />
                  Windows 推荐首选
                </span>
                <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/25">
                  免装环境
                </span>
              </div>
              <div className="space-y-1.5">
                <h3 className="text-lg font-semibold text-ink">Windows 桌面一体版</h3>
                <p className="text-xs text-ink-secondary leading-relaxed">
                  内嵌 Node 24 Hub 服务、Web 界面与 V2EX 边缘采集器。解压双击 <code className="font-mono">RecallDesktop.exe</code> 即可启动，托盘常驻且随窗口干净退出。
                </p>
              </div>
              <div className="mt-auto pt-2 flex flex-col gap-2">
                <a
                  href={`${RELEASES_URL}/latest`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-stone-900 hover:bg-stone-800 dark:bg-stone-100 dark:hover:bg-white text-white dark:text-stone-900 px-4 py-2.5 text-xs font-medium transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  下载 v0.1.0 正式版
                </a>
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-ink-secondary hover:text-ink px-4 py-2 text-xs font-medium transition-colors"
                >
                  查看历史与 Nightly 发行版
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            {/* Standalone Edge + Extension */}
            <div className="surface-card rounded-2xl p-6 space-y-4 flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-sky-700 dark:text-sky-400">
                  <Puzzle className="h-4 w-4" />
                  搭配 NAS / Docker 使用
                </span>
                <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-ink-muted border border-hairline">
                  ~173 KB
                </span>
              </div>
              <div className="space-y-1.5">
                <h3 className="text-lg font-semibold text-ink">独立边缘端 & 浏览器扩展</h3>
                <p className="text-xs text-ink-secondary leading-relaxed">
                  轻量级 <code className="font-mono">RecallEdge-Windows-x64.exe</code> 连接远程 Hub；也可加载 <code className="font-mono">apps/edge-extension</code> 浏览器扩展免 Cookie 同步。
                </p>
              </div>
              <div className="mt-auto pt-2 flex flex-col gap-2">
                <a
                  href={RELEASES_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-hairline bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-ink px-4 py-2.5 text-xs font-medium transition-colors"
                >
                  <Download className="h-3.5 w-3.5 text-sky-500" />
                  下载 RecallEdge.exe
                </a>
                <a
                  href={`${REPO_URL}/tree/main/apps/edge-extension`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-hairline bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-ink-secondary hover:text-ink px-4 py-2 text-xs font-medium transition-colors"
                >
                  获取 Chrome / Edge 扩展源码
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>

            {/* Docker Multi-Arch */}
            <div id="docker-deploy" className="scroll-mt-20 surface-card rounded-2xl p-6 space-y-4 flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                  <Layers className="h-4 w-4" />
                  Linux 服务器 / NAS
                </span>
                <span className="text-[10.5px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                  amd64 / arm64
                </span>
              </div>
              <div className="space-y-1.5">
                <h3 className="text-lg font-semibold text-ink">多架构 Docker 镜像</h3>
                <p className="text-xs text-ink-secondary leading-relaxed">
                  基于 Node 24 单文件 ESM 构建，镜像体积精简，数据挂载至 <code className="font-mono">/data</code>，内置健康检查与 Prometheus 指标。
                </p>
              </div>
              <div className="mt-auto rounded-xl bg-[#17181c] border border-[#282b34] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10.5px] font-mono text-stone-400">
                    ghcr.io/oneisall8955/recallit:latest
                  </span>
                  <CopyCmdButton value={DOCKER_CMD} />
                </div>
                <pre className="text-[10.5px] font-mono text-[#e8e5df] overflow-x-auto leading-relaxed">
                  <code>{DOCKER_CMD}</code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-hairline bg-[var(--bg-canvas)] py-8">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-4 text-xs text-ink-muted">
          <div className="flex items-center gap-2">
            <BrandMark size={20} />
            <span>Recall · 留痕（觅迹） — 自托管个人记忆与痕迹引擎</span>
          </div>
          <div className="flex flex-wrap items-center gap-5">
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink transition-colors"
            >
              GitHub 仓库
            </a>
            <a
              href={RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink transition-colors"
            >
              发行版 Releases
            </a>
            <a
              href={`${REPO_URL}/blob/main/docs/roadmap/cloudflare-workers-hub.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink transition-colors"
            >
              路线图
            </a>
            <a
              href={`${REPO_URL}/issues`}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-ink transition-colors"
            >
              反馈 Issues
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
