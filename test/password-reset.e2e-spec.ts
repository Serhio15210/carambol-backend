import { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { AccountLinkPayload } from '@/modules/notifications/types/account-link-payload';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

const keyOf = (token: string) =>
  `password-reset:${createHash('sha256').update(token).digest('hex')}`;

describe('Password reset (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let events: Repository<OutboxEvent>;

  const request = (email: string) => api(app).post('/api/v1/auth/password-reset').send({ email });
  const confirm = (token: string, newPassword = 'brand-new-pass') =>
    api(app).post('/api/v1/auth/password-reset/confirm').send({ token, newPassword });
  const login = (password: string) =>
    api(app).post('/api/v1/auth/login').send({ login: 'player1@example.com', password });
  // The token the user would find in the email: the worker reads it from the outbox row.
  const tokenFromOutbox = async () => {
    const [event] = await events.findBy({ type: OutboxEventType.PasswordResetRequested });
    return (event.payload as AccountLinkPayload).token;
  };

  beforeAll(async () => {
    app = await createTestApp();
    redis = app.get<Redis>(REDIS);
    events = app.get(DataSource).getRepository(OutboxEvent);
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 2a: request a link (your part)', () => {
    it('a known email: 202, one email in the outbox with a random 64-hex token', async () => {
      const { user } = await registerUser(app);

      await request('player1@example.com').expect(202);

      const all = await events.findBy({ type: OutboxEventType.PasswordResetRequested });
      expect(all).toHaveLength(1);
      const payload = all[0].payload as AccountLinkPayload;
      expect(payload.userId).toBe(user.id);
      expect(payload.token).toMatch(/^[0-9a-f]{64}$/);
    });

    it('Redis keeps the HASH of the token (not the token) with the user id, for 30 minutes', async () => {
      const { user } = await registerUser(app);

      await request('player1@example.com').expect(202);

      const token = await tokenFromOutbox();
      await expect(redis.get(keyOf(token))).resolves.toBe(user.id);
      await expect(redis.get(`password-reset:${token}`)).resolves.toBeNull();
      const ttl = await redis.ttl(keyOf(token));
      expect(ttl).toBeGreaterThan(29 * 60);
      expect(ttl).toBeLessThanOrEqual(30 * 60);
    });

    it('two requests give two different tokens (random, not derived from the user)', async () => {
      await registerUser(app);

      await request('player1@example.com').expect(202);
      await request('player1@example.com').expect(202);

      const all = await events.findBy({ type: OutboxEventType.PasswordResetRequested });
      const tokens = all.map((event) => (event.payload as AccountLinkPayload).token);
      expect(new Set(tokens).size).toBe(2);
    });

    it('an unknown email: the SAME answer, and nothing is sent', async () => {
      await registerUser(app);

      const known = await request('player1@example.com').expect(202);
      await resetDatabase(app);
      const unknown = await request('nobody@example.com').expect(202);

      expect(unknown.body).toEqual(known.body);
      await expect(events.count()).resolves.toBe(0);
    });

    it('the email is matched in any case (it is stored in lower case)', async () => {
      await registerUser(app);

      await request('  Player1@Example.COM ').expect(202);

      await expect(events.countBy({ type: OutboxEventType.PasswordResetRequested })).resolves.toBe(
        1,
      );
    });

    it('not an email: 400', async () => {
      await request('not-an-email').expect(400);
    });
  });

  describe('step 2b: use the link (your part)', () => {
    it('the token sets the new password: the new one works, the old one does not', async () => {
      await registerUser(app);
      await request('player1@example.com').expect(202);

      await confirm(await tokenFromOutbox()).expect(204);

      await login('brand-new-pass').expect(200);
      await login('password123').expect(401);
    });

    it('a link works only once', async () => {
      await registerUser(app);
      await request('player1@example.com').expect(202);
      const token = await tokenFromOutbox();

      await confirm(token).expect(204);
      await confirm(token, 'another-pass-1').expect(400);

      await login('brand-new-pass').expect(200);
    });

    it('two confirmations at the same moment: exactly one wins', async () => {
      await registerUser(app);
      await request('player1@example.com').expect(202);
      const token = await tokenFromOutbox();

      const statuses = (
        await Promise.all([confirm(token, 'first-pass-123'), confirm(token, 'second-pass-123')])
      ).map((res) => res.status);

      expect(statuses.sort()).toEqual([204, 400]);
    });

    it('an unknown or expired token: 400, nothing changes', async () => {
      await registerUser(app);
      await request('player1@example.com').expect(202);
      const token = await tokenFromOutbox();
      await redis.del(keyOf(token)); // what the TTL does after 30 minutes

      await confirm(token).expect(400);
      await confirm('a'.repeat(64)).expect(400);

      await login('password123').expect(200);
    });

    it('every device is logged out: old refresh and access tokens stop working', async () => {
      const tokens = await registerUser(app);
      await request('player1@example.com').expect(202);

      await confirm(await tokenFromOutbox()).expect(204);

      await api(app)
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(401);
      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${tokens.accessToken}`)
        .expect(401);
    });

    it('a malformed token or a short password: 400 from validation', async () => {
      await confirm('not-hex').expect(400);
      await confirm('a'.repeat(64), 'short').expect(400);
    });
  });
});
