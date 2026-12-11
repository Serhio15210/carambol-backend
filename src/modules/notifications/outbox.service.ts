import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { OutboxEvent } from './entities/outbox-event.entity';
import { NOTIFICATION_SENDER, NotificationSender } from './notification-sender';
import { OUTBOX_MAX_ATTEMPTS, retryDelayMs } from './retry-policy';

export const OUTBOX_BATCH_SIZE = 10;
// How long a claimed event stays invisible to other workers. Longer than any normal send, so a slow
// send is not taken twice; short enough that a crashed worker's events come back soon.
export const OUTBOX_LEASE_MS = 5 * 60_000;

// The worker side of the outbox: claim due events, send them, mark them sent.
@Injectable()
export class OutboxService {
  private readonly logger = new Logger(OutboxService.name);

  constructor(
    @InjectRepository(OutboxEvent) private readonly events: Repository<OutboxEvent>,
    private readonly dataSource: DataSource,
    @Inject(NOTIFICATION_SENDER) private readonly sender: NotificationSender,
  ) {}

  // Claims up to `size` due events for THIS worker, in ONE SQL statement:
  //   UPDATE outbox_events SET "nextAttemptAt" = <now + OUTBOX_LEASE_MS>      <- the lease
  //   WHERE id IN (SELECT id FROM outbox_events
  //                WHERE <not sent> AND <not failed> AND "nextAttemptAt" <= <now>
  //                ORDER BY "nextAttemptAt" LIMIT <size>
  //                FOR UPDATE SKIP LOCKED)                                     <- no two workers share a row
  //   RETURNING *
  // For an UPDATE, dataSource.query resolves to [rows, count]: only the rows are returned.
  async claimBatch(now: Date, size = OUTBOX_BATCH_SIZE): Promise<OutboxEvent[]> {
    const query = `UPDATE outbox_events
                   SET "nextAttemptAt" = $1
                   WHERE id IN (SELECT id
                                FROM outbox_events
                                WHERE "sentAt" IS NULL
                                  AND "failedAt" IS NULL
                                  AND "nextAttemptAt" <= $2
                                ORDER BY "nextAttemptAt" LIMIT $3
                                FOR UPDATE SKIP LOCKED) RETURNING *`;
    const result: [OutboxEvent[], number] = await this.dataSource.query(query, [
      new Date(now.getTime() + OUTBOX_LEASE_MS),
      now,
      size,
    ]);
    return result[0];
  }

  // One pass of the worker. The sending happens OUTSIDE any transaction (the lease protects the row),
  // and every event is marked on its own: one failure does not stop the others.
  async deliverDue(now = new Date()): Promise<number> {
    const batch = await this.claimBatch(now);
    let sent = 0;
    for (const event of batch) {
      try {
        await this.sender.send(event);
        await this.events.update(event.id, { sentAt: new Date() });
        sent += 1;
      } catch (err) {
        this.logger.warn(`Event ${event.id} (${event.type}) failed: ${String(err)}`);
        await this.markFailed(event, err, now);
      }
    }
    return sent;
  }

  // Records ONE failed attempt of a claimed event, in ONE update of
  // that row (this.events.update). The row is leased to us, so nobody else writes it meanwhile.
  //   attempts  -> event.attempts + 1
  //   lastError -> String(err)
  //   if the new attempts reached OUTBOX_MAX_ATTEMPTS: failedAt -> now (a dead letter, never claimed again)
  //   otherwise: nextAttemptAt -> now + retryDelayMs(<the new attempts>)
  async markFailed(event: OutboxEvent, err: unknown, now: Date): Promise<void> {
    const attempts = event.attempts + 1;
    await this.events.update(event.id, {
      attempts: attempts,
      lastError: String(err),
      failedAt: attempts >= OUTBOX_MAX_ATTEMPTS ? now : null,
      nextAttemptAt:
        attempts >= OUTBOX_MAX_ATTEMPTS
          ? event.nextAttemptAt
          : new Date(now.getTime() + retryDelayMs(attempts)),
    });
  }
}
