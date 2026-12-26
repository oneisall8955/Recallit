import type { SyncRunRecord } from '@recall/shared';
import type { RecallRepository } from '../db/repository.js';
import { createProxiedFetch } from '../net/proxy.js';

interface GitHubRepoPayload {
  id: number;
  full_name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  topics?: string[];
  homepage?: string | null;
  archived?: boolean;
  owner: { login: string };
  name: string;
}

interface GitHubStarItem {
  starred_at: string;
  repo: GitHubRepoPayload;
}

export interface GitHubSyncOptions {
  full?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  existingRun?: SyncRunRecord;
  onNewItems?: () => void;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error) {
    return err.name === 'AbortError' || /请求已取消|aborted/i.test(err.message);
  }
  return false;
}

export async function testGitHubConnection(
  token: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ login: string; name: string | null; publicRepos: number }> {
  if (!token.trim()) {
    throw new Error('请先输入 GitHub Personal Access Token');
  }
  const res = await fetchImpl('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token.trim()}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Recall-App/0.1',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`GitHub 认证失败 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    login: string;
    name?: string | null;
    public_repos?: number;
  };
  return {
    login: data.login,
    name: data.name ?? null,
    publicRepos: data.public_repos ?? 0,
  };
}

async function fetchRepoReadme(
  owner: string,
  repo: string,
  token: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.raw+json',
          'User-Agent': 'Recall-App/0.1',
        },
        signal,
      },
    );
    if (!res.ok) return '';
    const text = await res.text();
    return text.slice(0, 4000).trim();
  } catch (err) {
    if (isAbortError(err, signal)) throw err;
    return '';
  }
}

export async function syncGitHubStars(
  repo: RecallRepository,
  options: GitHubSyncOptions = {},
): Promise<SyncRunRecord> {
  const fetchImpl = options.fetchImpl ?? createProxiedFetch(() => repo.getSettings().proxy);
  const settings = repo.getSettings();
  const token = settings.github.token.trim();
  const signal = options.signal;

  if (!token) {
    throw new Error('尚未配置 GitHub Personal Access Token');
  }

  const mode = options.full ? 'full' : 'incremental';
  const run = options.existingRun ?? repo.createSyncRun('github_star', mode);
  if (options.existingRun && options.existingRun.status === 'queued') {
    repo.markSyncRunRunning(run.id);
  }
  const previousCursor = options.full ? null : repo.getLatestSyncCursor('github_star');

  let itemsFetched = 0;
  let itemsAdded = 0;
  let itemsUpdated = 0;
  let newestStarredAt: string | null = previousCursor;

  const finishCancelled = (): SyncRunRecord => {
    const cancelled = repo.finishSyncRun(run.id, {
      status: 'cancelled',
      itemsFetched,
      itemsAdded,
      itemsUpdated,
      cursor: previousCursor,
      error: '用户手动停止了同步',
    })!;
    if (itemsAdded > 0 && options.onNewItems) {
      options.onNewItems();
    }
    return cancelled;
  };

  try {
    if (signal?.aborted) {
      return finishCancelled();
    }

    // Update authenticated username opportunistically
    if (!settings.github.username) {
      try {
        const user = await testGitHubConnection(token, fetchImpl, signal);
        repo.saveSettings({ github: { username: user.login } });
      } catch (err) {
        if (isAbortError(err, signal)) {
          return finishCancelled();
        }
        // Proceed; /user/starred will surface auth error if token is invalid
      }
    }

    const perPage = 100;
    const maxPages = 50;

    for (let page = 1; page <= maxPages; page += 1) {
      if (signal?.aborted) {
        return finishCancelled();
      }

      const url = `https://api.github.com/user/starred?per_page=${perPage}&page=${page}&sort=created&direction=desc`;
      const res = await fetchImpl(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github.star+json',
          'User-Agent': 'Recall-App/0.1',
        },
        signal,
      });

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        throw new Error(`拉取 GitHub Star 失败 (HTTP ${res.status}): ${bodyText.slice(0, 200)}`);
      }

      const items = (await res.json()) as GitHubStarItem[];
      if (!Array.isArray(items) || items.length === 0) break;

      let reachedCursor = false;

      for (const item of items) {
        if (signal?.aborted) {
          return finishCancelled();
        }
        if (!item?.repo?.id) continue;
        const externalId = String(item.repo.id);
        const starredAt = item.starred_at || new Date().toISOString();

        if (!newestStarredAt || starredAt > newestStarredAt) {
          newestStarredAt = starredAt;
        }

        const existing = repo.getExternalMemory('github_star', externalId);

        if (previousCursor && starredAt <= previousCursor && existing) {
          reachedCursor = true;
          break;
        }

        itemsFetched += 1;
        const desc = item.repo.description?.trim() || '';
        let content = '';
        if (settings.github.fetchReadme && !existing) {
          const readmeExcerpt = await fetchRepoReadme(
            item.repo.owner.login,
            item.repo.name,
            token,
            fetchImpl,
            signal,
          );
          content = [desc, readmeExcerpt].filter(Boolean).join('\n\n');
        } else if (existing) {
          // Preserve existing README content when re-syncing without re-fetching README
          const prevDesc =
            typeof existing.rawMeta?.description === 'string'
              ? existing.rawMeta.description.trim()
              : '';
          if (desc === prevDesc) {
            content = existing.content;
          } else if (prevDesc && existing.content.startsWith(prevDesc)) {
            const remainder = existing.content.slice(prevDesc.length).replace(/^\n+/, '');
            content = [desc, remainder].filter(Boolean).join('\n\n');
          } else {
            content = existing.content ? [desc, existing.content].filter(Boolean).join('\n\n') : desc;
          }
        } else {
          content = desc;
        }

        const { record, action } = repo.upsertMemory({
          source: 'github_star',
          platform: 'github',
          action: 'starred',
          externalId,
          url: item.repo.html_url,
          title: item.repo.full_name,
          content,
          occurredAt: starredAt,
          aiTags: Array.isArray(item.repo.topics) ? item.repo.topics.slice(0, 6) : [],
          rawMeta: {
            description: item.repo.description ?? '',
            language: item.repo.language ?? null,
            stars: item.repo.stargazers_count ?? 0,
            topics: item.repo.topics ?? [],
            homepage: item.repo.homepage ?? null,
            archived: Boolean(item.repo.archived),
          },
        });

        if (action === 'inserted') {
          itemsAdded += 1;
          repo.recordSyncRunItem(run.id, record, 'added');
        } else if (action === 'updated') {
          itemsUpdated += 1;
          repo.recordSyncRunItem(run.id, record, 'updated');
        }
        repo.updateSyncRunProgress(run.id, { itemsFetched, itemsAdded, itemsUpdated });
      }

      if (reachedCursor || items.length < perPage) {
        break;
      }
    }

    const finished = repo.finishSyncRun(run.id, {
      status: 'success',
      itemsFetched,
      itemsAdded,
      itemsUpdated,
      cursor: newestStarredAt,
    })!;

    if (itemsAdded > 0 && options.onNewItems) {
      options.onNewItems();
    }

    return finished;
  } catch (err) {
    if (isAbortError(err, signal)) {
      return finishCancelled();
    }
    const message = err instanceof Error ? err.message : String(err);
    return repo.finishSyncRun(run.id, {
      status: 'error',
      itemsFetched,
      itemsAdded,
      itemsUpdated,
      cursor: previousCursor,
      error: message,
    })!;
  }
}
