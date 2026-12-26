import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { JOB_LOCK_KEYS, JobLockService } from '@/common/jobs/job-lock.service';
import { TableMediaService } from './table-media.service';

// Cleans abandoned uploads and finishes failed deletes. Every step is safe to repeat (S3 delete of a
// missing key is fine, row deletes are conditional), so the lock only saves duplicate S3 calls.
@Injectable()
export class TableMediaJobs {
  private readonly logger = new Logger(TableMediaJobs.name);

  constructor(
    private readonly media: TableMediaService,
    private readonly locks: JobLockService,
    private readonly config: ConfigService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'clean-up-media', waitForCompletion: true })
  async tick(): Promise<void> {
    if (!this.config.getOrThrow<boolean>('scheduler.enabled')) {
      return;
    }
    await this.cleanUpMedia();
  }

  async cleanUpMedia(now = new Date()): Promise<void> {
    const outcome = await this.locks.runExclusive(JOB_LOCK_KEYS.cleanUpMedia, () =>
      this.media.cleanUpMedia(now),
    );
    if (!outcome.ran) {
      this.logger.debug('cleanUpMedia skipped: another copy of the application is running it');
    } else if (outcome.result > 0) {
      this.logger.log(`Removed ${outcome.result} media item(s)`);
    }
  }
}
