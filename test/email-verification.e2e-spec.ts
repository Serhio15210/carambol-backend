import { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { AccountLinkPayload } from '@/modules/notifications/types/account-link-payload';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { User } from '@/modules/users/entities/user.entity';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

const keyOf = (token: string) => `email-verify:${createHash('sha256').update(token).digest('hex')}`;

describe('Email verification (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let events: Repository<OutboxEvent>;
  let users: Repository<User>;

  const send = (accessToken: string) =>
    api(app).post('/api/v1/auth/verify-email/send').set('Authorization', `Bearer ${accessToken}`);
  const confirm = (token: string) => api(app).post('/api/v1/auth/verify-email').send({ token });
  const sentTokens = async () =>
    (await events.findBy({ type: OutboxEventType.EmailVerificationRequested })).map(
      (event) => (event.payload as AccountLinkPayload).token,
    );

  beforeAll(async () => {
    app = await createTestApp();
    redis = app.get<Redis>(REDIS);
    events = app.get(DataSource).getRepository(OutboxEvent);
    users = app.get(DataSource).getRepository(User);
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 3a: send the link (your part)', () => {
    it('202, one email event with a 64-hex token, Redis keeps its hash for 24 hours', async () => {
      const { accessToken, user } = await registerUser(app);

      await send(accessToken).expect(202);

      const [token] = await sentTokens();
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      await expect(redis.get(keyOf(token))).resolves.toBe(user.id);
      expect(await redis.ttl(keyOf(token))).toBeGreaterThan(23 * 60 * 60);
    });

    it('a user without an email: 400, nothing is sent', async () => {
      const res = await api(app)
        .post('/api/v1/auth/register')
        .send({
          userName: 'nomail',
          firstName: 'No',
          lastName: 'Mail',
          phone: '+380671110009',
          password: 'password123',
        })
        .expect(201);

      await send((res.body as { accessToken: string }).accessToken).expect(400);
      await expect(
        events.countBy({ type: OutboxEventType.EmailVerificationRequested }),
      ).resolves.toBe(0);
    });

    it('an email that is already confirmed: 409, nothing is sent', async () => {
      const { accessToken, user } = await registerUser(app);
      await users.update({ id: user.id }, { emailVerifiedAt: new Date() });
      await events.clear(); // forget the link sent at registration

      await send(accessToken).expect(409);
      await expect(
        events.countBy({ type: OutboxEventType.EmailVerificationRequested }),
      ).resolves.toBe(0);
    });

    it('anonymous: 401', async () => {
      await api(app).post('/api/v1/auth/verify-email/send').expect(401);
    });
  });

  describe('confirm (ready)', () => {
    it('the link sets emailVerifiedAt, shown in /users/me; then sending again is 409', async () => {
      const { accessToken } = await registerUser(app);
      await send(accessToken).expect(202);
      const [token] = await sentTokens();

      await confirm(token).expect(204);

      const me = await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
      expect((me.body as { emailVerifiedAt: string | null }).emailVerifiedAt).not.toBeNull();
      await send(accessToken).expect(409);
    });

    it('a link works once; an unknown token is 400', async () => {
      const { accessToken } = await registerUser(app);
      await send(accessToken).expect(202);
      const [token] = await sentTokens();

      await confirm(token).expect(204);
      await confirm(token).expect(400);
      await confirm('b'.repeat(64)).expect(400);
    });

    it('a password reset token is not an email token (different keys)', async () => {
      const { user } = await registerUser(app);
      const resetLike = 'c'.repeat(64);
      await redis.set(
        `password-reset:${createHash('sha256').update(resetLike).digest('hex')}`,
        user.id,
      );

      await confirm(resetLike).expect(400);
    });
  });
});
