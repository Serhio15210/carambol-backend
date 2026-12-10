import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { OutboxService } from './outbox.service';

// The clock of the outbox worker. Every copy of the application runs it; no advisory lock is needed
// (unlike lesson 18): FOR UPDATE SKIP LOCKED + the lease give every copy its OWN events.
@Injectable()
export class OutboxJobs {
  private readonly logger = new Logger(OutboxJobs.name);

  constructor(
    private readonly outbox: OutboxService,
    private readonly config: ConfigService,
  ) {}

  // Every 10 seconds: a notification should not wait a whole minute.
  @Cron('*/10 * * * * *', { name: 'deliver-outbox', waitForCompletion: true })
  async tick(): Promise<void> {
    if (!this.config.getOrThrow<boolean>('scheduler.enabled')) {
      return;
    }
    const sent = await this.outbox.deliverDue();
    if (sent > 0) {
      this.logger.log(`Sent ${sent} notification(s)`);
    }
  }
}
