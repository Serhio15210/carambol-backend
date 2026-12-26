import { INestApplication } from '@nestjs/common';
import { createHash } from 'crypto';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { PhoneCodePayload } from '@/modules/notifications/types/phone-code-payload';
import { User } from '@/modules/users/entities/user.entity';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

const PHONE = '+380671110001'; // the phone of registerUser()

describe('Login by SMS code (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let events: Repository<OutboxEvent>;
  let users: Repository<User>;

  const requestCode = (phone = PHONE) =>
    api(app).post('/api/v1/auth/login/sms/send').send({ phone });
  const login = (code: string, phone = PHONE) =>
    api(app).post('/api/v1/auth/login/sms').send({ phone, code });
  const loginCodes = async () =>
    (await events.findBy({ type: OutboxEventType.PhoneCodeRequested }))
      .map((event) => event.payload as PhoneCodePayload)
      .filter((payload) => payload.purpose === 'login');
  const lastLoginCode = async () => {
    const codes = await loginCodes();
    return codes[codes.length - 1].code;
  };
  const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
  // A registered user whose phone is confirmed; the outbox starts empty.
  const confirmedUser = async () => {
    const registered = await registerUser(app);
    await users.update({ id: registered.user.id }, { phoneVerifiedAt: new Date() });
    await events.clear();
    return registered;
  };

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

  describe('request a code (ready)', () => {
    it('a confirmed phone: 202, a login SMS, Redis keeps the hash under login-code:<user>', async () => {
      const { user } = await confirmedUser();

      await requestCode().expect(202);

      const code = await lastLoginCode();
      await expect(redis.get(`login-code:${user.id}`)).resolves.toBe(
        createHash('sha256').update(code).digest('hex'),
      );
    });

    it('unknown and unconfirmed phones: the SAME 202 answer, and no SMS', async () => {
      await registerUser(app); // phone not confirmed
      await events.clear();

      const unconfirmed = await requestCode().expect(202);
      const unknown = await requestCode('+380671119999').expect(202);

      expect(unknown.body).toEqual(unconfirmed.body);
      await expect(events.count()).resolves.toBe(0);
    });

    it('not a phone: 400', async () => {
      await requestCode('12345').expect(400);
    });
  });

  describe('step 4: log in with the code (your part)', () => {
    it('the right code: 200 with tokens and the user, the token opens /users/me', async () => {
      const { user } = await confirmedUser();
      await requestCode().expect(202);

      const res = await login(await lastLoginCode()).expect(200);
      const body = res.body as { accessToken: string; refreshToken: string; user: { id: string } };

      expect(body.user.id).toBe(user.id);
      expect(body.refreshToken).toEqual(expect.any(String));
      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${body.accessToken}`)
        .expect(200);
    });

    it('a code works only once', async () => {
      await confirmedUser();
      await requestCode().expect(202);
      const code = await lastLoginCode();

      await login(code).expect(200);
      await login(code).expect(400);
    });

    it('wrong code, unknown phone, no code requested: the same 400 answer', async () => {
      await confirmedUser();

      const noCode = await login('123456').expect(400);
      await requestCode().expect(202);
      const wrongCode = await login(wrong(await lastLoginCode())).expect(400);
      const unknownPhone = await login('123456', '+380671119999').expect(400);

      // the error body carries a timestamp: compare what the client reads
      const message = (res: { body: unknown }) => (res.body as { message: string[] }).message;
      expect(message(wrongCode)).toEqual(message(noCode));
      expect(message(unknownPhone)).toEqual(message(noCode));
    });

    it('an unconfirmed phone cannot log in even with a code planted in Redis', async () => {
      const { user } = await registerUser(app); // phone NOT confirmed
      await redis.set(`login-code:${user.id}`, createHash('sha256').update('123456').digest('hex'));

      await login('123456').expect(400);
    });

    it('the 6th attempt is 429 and burns the code: then even the right one is refused', async () => {
      const { user } = await confirmedUser();
      await requestCode().expect(202);
      const code = await lastLoginCode();

      for (let i = 0; i < 5; i++) {
        await login(wrong(code)).expect(400);
      }
      const locked = await login(wrong(code)).expect(429);
      expect(Number(locked.headers['retry-after'])).toBeGreaterThan(0);
      await expect(redis.get(`login-code:${user.id}`)).resolves.toBeNull();

      await login(code).expect(429);
    });

    it('the attempt counter dies by itself (has a TTL), it does not live in Redis forever', async () => {
      const { user } = await confirmedUser();
      await requestCode().expect(202);

      await login(wrong(await lastLoginCode())).expect(400);

      const ttl = await redis.ttl(`login-code-attempts:${user.id}`);
      expect(ttl).toBeGreaterThan(0); // -1 = no TTL: the key would never go away
    });

    it('a NEW code after the lock gives new attempts', async () => {
      await confirmedUser();
      await requestCode().expect(202);
      const first = await lastLoginCode();
      for (let i = 0; i < 6; i++) {
        await login(wrong(first));
      }

      await requestCode().expect(202);
      await login(await lastLoginCode()).expect(200);
    });

    it('purposes do not mix: a "confirm your phone" code does not log in', async () => {
      const { accessToken, user } = await registerUser(app);
      await users.update({ id: user.id }, { phoneVerifiedAt: null });
      const verifyCodes = (await events.findBy({ type: OutboxEventType.PhoneCodeRequested })).map(
        (event) => event.payload as PhoneCodePayload,
      );
      const verifyCode = verifyCodes.find((payload) => payload.purpose === 'verify')!.code;
      await api(app)
        .post('/api/v1/auth/verify-phone')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ code: verifyCode })
        .expect(204); // the phone is confirmed now, the verify code is burned

      await login(verifyCode).expect(400);
    });
  });
});
