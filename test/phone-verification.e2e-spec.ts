import { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { PhoneCodePayload } from '@/modules/notifications/types/phone-code-payload';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

describe('Phone verification (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let events: Repository<OutboxEvent>;

  const send = (accessToken: string) =>
    api(app).post('/api/v1/auth/verify-phone/send').set('Authorization', `Bearer ${accessToken}`);
  const confirm = (accessToken: string, code: string) =>
    api(app)
      .post('/api/v1/auth/verify-phone')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ code });
  const me = async (accessToken: string) =>
    (
      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200)
    ).body as { phoneVerifiedAt: string | null };
  const lastCode = async () => {
    const all = await events.find({
      where: { type: OutboxEventType.PhoneCodeRequested },
      order: { createdAt: 'DESC' },
    });
    return (all[0].payload as PhoneCodePayload).code;
  };
  // Any 6 digits that are NOT the real code.
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');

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

  describe('send the code (ready)', () => {
    it('202: a 6-digit code goes to the SMS outbox, Redis keeps only its hash for 10 minutes', async () => {
      const { accessToken, user } = await registerUser(app);

      await send(accessToken).expect(202);

      const code = await lastCode();
      expect(code).toMatch(/^\d{6}$/);
      const stored = await redis.get(`phone-code:${user.id}`);
      expect(stored).toBe(createHash('sha256').update(code).digest('hex'));
      expect(await redis.ttl(`phone-code:${user.id}`)).toBeGreaterThan(9 * 60);
    });

    it('anonymous: 401; a code that is not 6 digits: 400', async () => {
      const { accessToken } = await registerUser(app);

      await api(app).post('/api/v1/auth/verify-phone/send').expect(401);
      await confirm(accessToken, '12345').expect(400);
      await confirm(accessToken, 'abcdef').expect(400);
    });
  });

  describe('step 3b: check the code (your part)', () => {
    it('the right code: 204, phoneVerifiedAt is set, and the code cannot be used again', async () => {
      const { accessToken } = await registerUser(app);
      await send(accessToken).expect(202);
      const code = await lastCode();

      await confirm(accessToken, code).expect(204);

      expect((await me(accessToken)).phoneVerifiedAt).not.toBeNull();
      await confirm(accessToken, code).expect(400);
      await send(accessToken).expect(409);
    });

    it('a wrong code: 400 and nothing changes; the right one still works after it', async () => {
      const { accessToken } = await registerUser(app);
      await send(accessToken).expect(202);
      const code = await lastCode();

      await confirm(accessToken, wrong(code)).expect(400);
      expect((await me(accessToken)).phoneVerifiedAt).toBeNull();

      await confirm(accessToken, code).expect(204);
    });

    it('no code was requested: 400', async () => {
      const { accessToken, user } = await registerUser(app);
      await redis.del(`phone-code:${user.id}`); // forget the code sent at registration

      await confirm(accessToken, '123456').expect(400);
    });

    it('the 6th attempt is 429 with Retry-After, and then even the RIGHT code is refused', async () => {
      const { accessToken } = await registerUser(app);
      await send(accessToken).expect(202);
      const code = await lastCode();

      for (let i = 0; i < 5; i++) {
        await confirm(accessToken, wrong(code)).expect(400);
      }
      const locked = await confirm(accessToken, wrong(code)).expect(429);
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);

      await confirm(accessToken, code).expect(429);
      expect((await me(accessToken)).phoneVerifiedAt).toBeNull();
    });

    it('the code is burned after the limit: a NEW code gives new attempts and works', async () => {
      const { accessToken, user } = await registerUser(app);
      await send(accessToken).expect(202);
      const first = await lastCode();
      for (let i = 0; i < 6; i++) {
        await confirm(accessToken, wrong(first));
      }
      await expect(redis.get(`phone-code:${user.id}`)).resolves.toBeNull();

      await send(accessToken).expect(202);
      await confirm(accessToken, await lastCode()).expect(204);
    });

    it("one user's code does not confirm another user's phone", async () => {
      const a = await registerUser(app);
      const b = await registerUser(app, {
        userName: 'player2',
        email: 'player2@example.com',
        phone: '+380671110002',
      });
      await send(a.accessToken).expect(202);
      const codeOfA = await lastCode();

      await confirm(b.accessToken, codeOfA).expect(400);
      expect((await me(b.accessToken)).phoneVerifiedAt).toBeNull();
    });
  });
});
