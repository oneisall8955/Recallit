import type { EnrichmentStatus, MemoryRecord } from '@recall/shared';
import type { AlertService } from '../alerts/notifier.js';
import type { RecallRepository } from '../db/repository.js';
import { createProxiedFetch } from '../net/proxy.js';
import { chatCompletion, createEmbedding, resolveEmbeddingConfig } from './client.js';

function buildEmbeddingText(memory: MemoryRecord): string {
  return [
    memory.title,
    memory.counterpart ? `互动对象: ${memory.counterpart}` : '',
    memory.aiSummary,
    memory.aiTags.length > 0 ? `标签: ${memory.aiTags.join(', ')}` : '',
    memory.myTrace ? `我的痕迹: ${memory.myTrace.slice(0, 600)}` : '',
    memory.userNote ? `我的批注: ${memory.userNote.slice(0, 600)}` : '',
    memory.content.slice(0, 1500),
  ]
    .filter(Boolean)
    .join('\n');
}

function parseEnrichmentJson(raw: string): {
  summary: string;
  tags: string[];
  keywords: string[];
} | null {
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    const parsed = JSON.parse(cleaned) as {
      summary?: unknown;
      tags?: unknown;
      keywords?: unknown;
    };
    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
      : [];
    const keywords = Array.isArray(parsed.keywords)
      ? parsed.keywords
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((x) => x.trim())
      : [];
    if (!summary && tags.length === 0) return null;
    return { summary, tags: tags.slice(0, 6), keywords: keywords.slice(0, 10) };
  } catch {
    return null;
  }
}

export class MemoryEnricher {
  private running = false;
  private processedInBatch = 0;
  private lastError: string | null = null;
  private alertService?: AlertService;

  constructor(
    private readonly repo: RecallRepository,
    alertService?: AlertService,
  ) {
    this.alertService = alertService;
  }

  setAlertService(svc: AlertService): void {
    this.alertService = svc;
  }

  getStatus(): EnrichmentStatus {
    const stats = this.repo.getStats();
    return {
      running: this.running,
      pendingCount: stats.pendingEnrichment,
      embeddedCount: stats.embeddedCount,
      totalCount: stats.totalMemories,
      processedInBatch: this.processedInBatch,
      lastError: this.lastError,
    };
  }

  async runBatch(limit = 20): Promise<EnrichmentStatus> {
    if (this.running) {
      return this.getStatus();
    }

    const settings = this.repo.getSettings();
    const embedCfg = resolveEmbeddingConfig(settings.ai);
    const hasChat = Boolean(settings.ai.apiKey);
    if (!settings.ai.enabled || (!hasChat && !embedCfg.isConfigured)) {
      this.lastError = '请先在设置中启用并配置 AI（Chat API Key 或独立 Embedding 供应商）';
      return this.getStatus();
    }

    this.running = true;
    this.processedInBatch = 0;
    this.lastError = null;

    try {
      const fetchImpl = createProxiedFetch(() => this.repo.getSettings().proxy);

      // Generate summaries/tags only when Chat API Key is configured
      if (hasChat) {
        const summaryModel = settings.ai.summaryModel || settings.ai.chatModel;
        const pending = this.repo.listUnenrichedMemories(limit);

        for (const memory of pending) {
          try {
            const snippet = [
              `来源: ${memory.platform} / ${memory.action} (${memory.source})`,
              `标题: ${memory.title}`,
              memory.counterpart ? `互动对象: ${memory.counterpart}` : '',
              memory.url ? `链接: ${memory.url}` : '',
              memory.myTrace ? `我的互动/回复: ${memory.myTrace.slice(0, 600)}` : '',
              memory.userNote ? `我的批注: ${memory.userNote.slice(0, 400)}` : '',
              memory.content ? `正文/README 摘录:\n${memory.content.slice(0, 2200)}` : '',
            ]
              .filter(Boolean)
              .join('\n');

            const raw = await chatCompletion(
              settings.ai,
              [
                {
                  role: 'system',
                  content:
                    '你是个人知识回忆助手。请根据用户收藏的项目、帖子或笔记，输出严格 JSON：{"summary":"一句话中文核心摘要(<=60字，说明它是什么以及解决什么痛点)","tags":["3-5个简短中文或技术标签"],"keywords":["5-8个可能用来回忆搜索的中英文同义词或场景词"]}。不要输出多余文字。',
                },
                { role: 'user', content: snippet },
              ],
              { model: summaryModel, temperature: 0.2, maxTokens: 350, responseFormatJson: true, fetchImpl },
            );

            const parsed = parseEnrichmentJson(raw);
            if (parsed) {
              this.repo.saveEnrichment(memory.id, {
                aiSummary: parsed.summary,
                aiTags: parsed.tags,
                aiKeywords: parsed.keywords,
              });
            }
            this.processedInBatch += 1;
          } catch (err) {
            this.lastError = err instanceof Error ? err.message : String(err);
          }
        }
      }

      // Generate embeddings if configured (same provider or separate provider)
      if (embedCfg.isConfigured) {
        const missingEmbeds = this.repo.listMemoriesMissingEmbedding(embedCfg.model, limit);
        for (const memory of missingEmbeds) {
          try {
            const text = buildEmbeddingText(memory);
            if (!text.trim()) continue;
            const vec = await createEmbedding(settings.ai, text, fetchImpl);
            this.repo.saveEmbedding(memory.id, embedCfg.model, vec);
            this.processedInBatch += 1;
          } catch (err) {
            this.lastError = err instanceof Error ? err.message : String(err);
            break;
          }
        }
      }
      if (this.lastError && this.alertService) {
        void this.alertService.emitAlert({
          dedupeKey: 'ai_enrich_failed',
          eventName: 'ai_enrich_failed',
          severity: 'warning',
          source: 'ai_enricher',
          title: 'AI 摘要/向量生成失败',
          detail: this.lastError,
        });
      } else if (!this.lastError && this.processedInBatch > 0) {
        this.repo.resolveAlertsByDedupeKey('ai_enrich_failed');
      }
    } finally {
      this.running = false;
    }

    return this.getStatus();
  }
}
