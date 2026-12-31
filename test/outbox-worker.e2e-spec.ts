import { INestApplication } from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource, IsNull, Repository } from 'typeorm';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { NotificationSender } from '@/modules/notifications/notification-sender';
import { OutboxJobs } from '@/modules/notifications/outbox.jobs';
import { OUTBOX_LEASE_MS, OutboxService } from '@/modules/notifications/outbox.service';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { createTestApp, resetDatabase } from './utils/test-app';

// Records what would be sent. failIds: these events throw, like a mail server that refuses them.
class FakeNotificationSender implements NotificationSender {
  sent: string[] = [];
  failIds = new Set<string>();

  send(event: OutboxEvent): Promise<void> {
    if (this.failIds.has(event.id)) {
      return Promise.reject(new Error('mail server said no'));
    }
    this.sent.push(event.id);
    return Promise.resolve();
  }

  reset() {
    this.sent = [];
    this.failIds.clear();
  }
}

const NOW = new Date('2030-01-07T10:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

// Lesson 23, step 3: the worker claims due events with FOR UPDATE SKIP LOCKED and a lease, sends them
// outside any transaction and marks them sent.
describe('Outbox worker (e2e)', () => {
  let app: INestApplication;
  let events: Repository<OutboxEvent>;
  let outbox: OutboxService;
  let sender: FakeNotificationSender;

  // n events that are due, the oldest first (one minute apart, all before NOW).
  const dueEvents = async (n: number) => {
    const rows: OutboxEvent[] = [];
    for (let i = 0; i < n; i += 1) {
      rows.push(
        await events.save(
          events.create({
            type: OutboxEventType.OrderReserved,
            payload: { userId: `user-${i}`, orderIds: [] },
            nextAttemptAt: minutes(-n + i),
          }),
        ),
      );
    }
    return rows;
  };

  beforeAll(async () => {
    sender = new FakeNotificationSender();
    app = await createTestApp({ notificationSender: sender });
    events = app.get(DataSource).getRepository(OutboxEvent);
    outbox = app.get(OutboxService);
  });

  beforeEach(async () => {
    sender.reset();
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('claimBatch (your part)', () => {
    it('claims due events, the oldest first, at most `size`, and leases them until now + lease', async () => {
      const rows = await dueEvents(3);

      const claimed = await outbox.claimBatch(NOW, 2);

      // UPDATE ... RETURNING gives no order guarantee: check WHICH events were claimed, not their order.
      expect(claimed.map((event) => event.id).sort()).toEqual([rows[0].id, rows[1].id].sort());
      // Real OutboxEvent fields come back (RETURNING *), not [rows, count].
      const first = claimed.find((event) => event.id === rows[0].id);
      expect(first?.type).toBe(OutboxEventType.OrderReserved);
      expect(first?.payload).toEqual({ userId: 'user-0', orderIds: [] });
      const leased = await events.findOneByOrFail({ id: rows[0].id });
      expect(leased.nextAttemptAt.getTime()).toBe(NOW.getTime() + OUTBOX_LEASE_MS);
      // The third one was not taken: still due.
      const third = await events.findOneByOrFail({ id: rows[2].id });
      expect(third.nextAttemptAt.getTime()).toBeLessThanOrEqual(NOW.getTime());
    });

    it('does not claim sent, failed or not-yet-due events', async () => {
      await events.save([
        events.create({
          type: OutboxEventType.OrderReserved,
          payload: {},
          nextAttemptAt: minutes(-5),
          sentAt: minutes(-4),
        }),
        events.create({
          type: OutboxEventType.OrderReserved,
          payload: {},
          nextAttemptAt: minutes(-5),
          failedAt: minutes(-4),
        }),
        events.create({
          type: OutboxEventType.OrderReserved,
          payload: {},
          nextAttemptAt: minutes(1),
        }),
      ]);

      await expect(outbox.claimBatch(NOW, 10)).resolves.toEqual([]);
    });

    it('nothing is due: an empty list, no error', async () => {
      await expect(outbox.claimBatch(NOW, 10)).resolves.toEqual([]);
    });

    it('a leased event is invisible until the lease runs out, then it can be claimed again', async () => {
      const [row] = await dueEvents(1);
      await outbox.claimBatch(NOW, 10);

      await expect(outbox.claimBatch(minutes(1), 10)).resolves.toEqual([]);

      const later = new Date(NOW.getTime() + OUTBOX_LEASE_MS);
      const again = await outbox.claimBatch(later, 10);
      expect(again.map((event) => event.id)).toEqual([row.id]);
    });

    // Two plain Promise.all calls finish too fast to overlap, so the test plays worker A itself: it
    // holds a row lock on the 10 oldest events (an open transaction), and worker B claims meanwhile.
    it('while another worker holds the 10 oldest events, a claim takes the NEXT 10 at once', async () => {
      const rows = await dueEvents(20);
      const workerA = app.get(DataSource).createQueryRunner();
      await workerA.connect();
      await workerA.startTransaction();
      try {
        await workerA.query(`SELECT id FROM outbox_events WHERE id = ANY($1) FOR UPDATE`, [
          rows.slice(0, 10).map((row) => row.id),
        ]);

        // Without SKIP LOCKED the claim would WAIT for worker A: give it 3 seconds at most.
        const timeout = new Promise<'waited'>((resolve) =>
          setTimeout(() => resolve('waited'), 3000),
        );
        const claimed = await Promise.race([outbox.claimBatch(NOW, 10), timeout]);

        expect(claimed).not.toBe('waited');
        expect((claimed as OutboxEvent[]).map((event) => event.id).sort()).toEqual(
          rows
            .slice(10)
            .map((row) => row.id)
            .sort(),
        );
      } finally {
        await workerA.rollbackTransaction();
        await workerA.release();
      }
    });
  });

  describe('deliverDue', () => {
    it('sends every claimed event and marks it sent; the next pass sends nothing again', async () => {
      const rows = await dueEvents(3);

      await expect(outbox.deliverDue(NOW)).resolves.toBe(3);

      expect(sender.sent.sort()).toEqual(rows.map((row) => row.id).sort());
      expect(await events.countBy({ sentAt: IsNull() })).toBe(0);

      const later = new Date(NOW.getTime() + OUTBOX_LEASE_MS * 2);
      await expect(outbox.deliverDue(later)).resolves.toBe(0);
      expect(sender.sent).toHaveLength(3);
    });

    it('one failing event does not stop the others; it stays unsent and comes back after the lease', async () => {
      const [bad, good] = await dueEvents(2);
      sender.failIds.add(bad.id);

      await expect(outbox.deliverDue(NOW)).resolves.toBe(1);

      expect(sender.sent).toEqual([good.id]);
      expect((await events.findOneByOrFail({ id: bad.id })).sentAt).toBeNull();

      sender.failIds.clear();
      const later = new Date(NOW.getTime() + OUTBOX_LEASE_MS);
      await expect(outbox.deliverDue(later)).resolves.toBe(1);
      expect(sender.sent).toEqual([good.id, bad.id]);
    });
  });

  describe('step 4: retries with a growing pause, then a dead letter (your part)', () => {
    // A due event that has already failed `attempts` times, and the sender refuses it again.
    const failingEvent = async (attempts: number) => {
      const row = await events.save(
        events.create({
          type: OutboxEventType.OrderCancelled,
          payload: { userId: 'u', orderIds: [] },
          nextAttemptAt: minutes(-1),
          attempts,
        }),
      );
      sender.failIds.add(row.id);
      return row;
    };

    it('the first failure: attempts 1, the error is kept, the next try in 1 minute', async () => {
      const row = await failingEvent(0);

      await outbox.deliverDue(NOW);

      const after = await events.findOneByOrFail({ id: row.id });
      expect(after.attempts).toBe(1);
      expect(after.lastError).toContain('mail server said no');
      expect(after.nextAttemptAt.getTime()).toBe(minutes(1).getTime());
      expect(after.failedAt).toBeNull();
      expect(after.sentAt).toBeNull();
    });

    it('the third failure waits 4 minutes', async () => {
      const row = await failingEvent(2);

      await outbox.deliverDue(NOW);

      const after = await events.findOneByOrFail({ id: row.id });
      expect(after.attempts).toBe(3);
      expect(after.nextAttemptAt.getTime()).toBe(minutes(4).getTime());
      expect(after.failedAt).toBeNull();
    });

    it('the fifth failure gives up: failedAt is set and the event is never claimed again', async () => {
      const row = await failingEvent(4);

      await outbox.deliverDue(NOW);

      const after = await events.findOneByOrFail({ id: row.id });
      expect(after.attempts).toBe(5);
      expect(after.failedAt?.getTime()).toBe(NOW.getTime());
      expect(after.lastError).toContain('mail server said no');

      sender.failIds.clear();
      const muchLater = minutes(60 * 24);
      await expect(outbox.claimBatch(muchLater, 10)).resolves.toEqual([]);
    });

    it('it is not retried before its pause is over, and it is sent when the pause is over', async () => {
      const row = await failingEvent(0);
      await outbox.deliverDue(NOW); // fails, next try at NOW + 1 minute
      sender.failIds.clear();

      await expect(outbox.deliverDue(new Date(NOW.getTime() + 30_000))).resolves.toBe(0);
      await expect(outbox.deliverDue(minutes(1))).resolves.toBe(1);

      expect(sender.sent).toEqual([row.id]);
    });
  });

  describe('the clock', () => {
    it('is registered as a cron job named deliver-outbox', () => {
      expect(app.get(SchedulerRegistry).getCronJob('deliver-outbox')).toBeDefined();
    });

    it('does nothing while SCHEDULER_ENABLED=false (as in the tests)', async () => {
      await dueEvents(1);

      await app.get(OutboxJobs).tick();

      expect(sender.sent).toHaveLength(0);
    });
  });
});
