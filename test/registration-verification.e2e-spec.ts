import { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { User } from '@/modules/users/entities/user.entity';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

describe('Verification at registration (e2e, step 3c: your part)', () => {
  let app: INestApplication;
  let redis: Redis;
  let events: Repository<OutboxEvent>;

  const typesSent = async () => (await events.find()).map((event) => event.type).sort();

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

  it('with an email and a phone: the link and the code go out at once', async () => {
    const { user } = await registerUser(app);

    expect(await typesSent()).toEqual(
      [OutboxEventType.EmailVerificationRequested, OutboxEventType.PhoneCodeRequested].sort(),
    );
    await expect(redis.exists(`phone-code:${user.id}`)).resolves.toBe(1);
  });

  it('without an email: 201 and only the SMS code', async () => {
    await api(app)
      .post('/api/v1/auth/register')
      .send({
        userName: 'nomail',
        firstName: 'No',
        lastName: 'Mail',
        phone: '+380671110009',
        password: 'password123',
      })
      .expect(201);

    expect(await typesSent()).toEqual([OutboxEventType.PhoneCodeRequested]);
  });

  describe('Redis is down', () => {
    beforeEach(() => {
      redis.disconnect(); // the app's own client now fails every command at once
    });

    afterEach(async () => {
      await redis.connect();
    });

    it('the registration still succeeds (201 with tokens), nothing is sent, the account exists', async () => {
      const { accessToken, user } = await registerUser(app);

      expect(accessToken).toEqual(expect.any(String));
      await expect(events.count()).resolves.toBe(0);
      await expect(app.get(DataSource).getRepository(User).existsBy({ id: user.id })).resolves.toBe(
        true,
      );
    });
  });
});
