import { Cron } from 'croner';
import type { RecallRepository } from '../db/repository.js';
import type { SyncCoordinator } from '../sync/coordinator.js';
import { syncGitHubStars } from '../connectors/github.js';
import { syncV2ex } from '../connectors/v2ex.js';
import type { EdgeGateway } from '../edge/gateway.js';
import type { MemoryEnricher } from '../ai/enricher.js';

export class SyncScheduler {
  private githubJob: Cron | null = null;
  private v2exJob: Cron | null = null;

  constructor(
    private readonly repo: RecallRepository,
    private readonly enricher: MemoryEnricher,
    private readonly edgeGateway?: EdgeGateway,
    private readonly coordinator?: SyncCoordinator,
  ) {}

  start(): void {
    this.reload();
  }

  stop(): void {
    if (this.githubJob) {
      this.githubJob.stop();
      this.githubJob = null;
    }
    if (this.v2exJob) {
      this.v2exJob.stop();
      this.v2exJob = null;
    }
  }

  reload(): void {
    this.stop();
    const settings = this.repo.getSettings();

    const triggerEnrich = () => {
      const s = this.repo.getSettings();
      if (s.ai.enabled && s.ai.apiKey) {
        void this.enricher.runBatch(20);
      }
    };

    if (settings.github.enabled && settings.github.token && settings.github.syncCron) {
      try {
        this.githubJob = new Cron(settings.github.syncCron, async () => {
          try {
            if (this.coordinator) {
              this.coordinator.trigger('github', { full: false, queueIfBusy: false });
            } else {
              await syncGitHubStars(this.repo, { onNewItems: triggerEnrich });
            }
          } catch (err) {
            console.error('[Scheduler] GitHub sync failed:', err);
          }
        });
      } catch (err) {
        console.error('[Scheduler] Invalid GitHub cron expression:', err);
      }
    }

    if (settings.v2ex.enabled && settings.v2ex.syncCron) {
      try {
        this.v2exJob = new Cron(settings.v2ex.syncCron, async () => {
          try {
            if (this.coordinator) {
              this.coordinator.trigger('v2ex', { full: false, queueIfBusy: false });
            } else {
              await syncV2ex(this.repo, {
                edgeGateway: this.edgeGateway,
                onNewItems: triggerEnrich,
              });
            }
          } catch (err) {
            console.error('[Scheduler] V2EX sync failed:', err);
          }
        });
      } catch (err) {
        console.error('[Scheduler] Invalid V2EX cron expression:', err);
      }
    }
  }
}
