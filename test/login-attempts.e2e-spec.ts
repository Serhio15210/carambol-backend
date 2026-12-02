import { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';
import { REDIS } from '@/database/redis.module';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_SECONDS,
  LoginAttemptsService,
  loginFailKey,
} from '@/modules/auth/login-attempts.service';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

const LOGIN = 'ivan@example.com';
const IP = '203.0.113.7';

// The counter against a REAL Redis (test database 1): INCR, the key lifetime and NX are Redis
// behaviour, a fake would only repeat what we believe about them.
describe('Login attempts: the failure counter in Redis (e2e)', () => {
  let app: INestApplication;
  let attempts: LoginAttemptsService;
  let redis: Redis;

  const failTimes = async (n: number, ip = IP) => {
    for (let i = 0; i < n; i++) await attempts.recordFailure(LOGIN, ip);
  };

  beforeAll(async () => {
    app = await createTestApp();
    attempts = app.get(LoginAttemptsService);
    redis = app.get<Redis>(REDIS);
  });

  beforeEach(async () => {
    await resetDatabase(app); // also empties Redis
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 2a', () => {
    it('a clean login is not locked', async () => {
      await expect(attempts.assertNotLocked(LOGIN, IP)).resolves.toBeUndefined();
    });

    it('4 failures: still allowed; the 5th locks it with 429 and the seconds left in the window', async () => {
      await failTimes(LOGIN_MAX_FAILURES - 1);
      await expect(attempts.assertNotLocked(LOGIN, IP)).resolves.toBeUndefined();

      await failTimes(1);

      const error = await attempts.assertNotLocked(LOGIN, IP).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TooManyRequestsException);
      const retryAfter = (error as TooManyRequestsException).retryAfterSeconds;
      expect(retryAfter).toBeGreaterThan(LOGIN_WINDOW_SECONDS - 10);
      expect(retryAfter).toBeLessThanOrEqual(LOGIN_WINDOW_SECONDS);
    });

    it('the counter lives in Redis under login-fail:<login>:<ip> and ALWAYS has a lifetime', async () => {
      await failTimes(1);

      expect(await redis.get(loginFailKey(LOGIN, IP))).toBe('1');
      const ttl = await redis.ttl(loginFailKey(LOGIN, IP));
      expect(ttl).toBeGreaterThan(0); // -1 would mean "lives forever": a lock that never ends
      expect(ttl).toBeLessThanOrEqual(LOGIN_WINDOW_SECONDS);
    });

    it('later failures do NOT move the end of the window (fixed window)', async () => {
      await failTimes(1);
      await redis.expire(loginFailKey(LOGIN, IP), 100); // pretend the window is nearly over

      await failTimes(1);

      expect(await redis.get(loginFailKey(LOGIN, IP))).toBe('2');
      expect(await redis.ttl(loginFailKey(LOGIN, IP))).toBeLessThanOrEqual(100);
    });

    it('the lock is per IP: the same login from another IP is still allowed', async () => {
      await failTimes(LOGIN_MAX_FAILURES, '198.51.100.1');

      await expect(attempts.assertNotLocked(LOGIN, IP)).resolves.toBeUndefined();
      await expect(attempts.assertNotLocked(LOGIN, '198.51.100.1')).rejects.toBeInstanceOf(
        TooManyRequestsException,
      );
    });

    it('reset forgets the failures (the key is gone)', async () => {
      await failTimes(LOGIN_MAX_FAILURES);

      await attempts.reset(LOGIN, IP);

      expect(await redis.exists(loginFailKey(LOGIN, IP))).toBe(0);
      await expect(attempts.assertNotLocked(LOGIN, IP)).resolves.toBeUndefined();
    });

    it('two copies of the app failing at the same moment: every failure is counted (INCR is atomic)', async () => {
      await Promise.all(Array.from({ length: 20 }, () => attempts.recordFailure(LOGIN, IP)));

      expect(await redis.get(loginFailKey(LOGIN, IP))).toBe('20');
    });
  });

  describe('step 2b-1: POST /auth/login', () => {
    const login = (loginValue: string, password: string) =>
      api(app).post('/api/v1/auth/login').send({ login: loginValue, password });

    beforeEach(async () => {
      await registerUser(app); // player1@example.com / password123
    });

    it('5 wrong passwords: 401 each; then 429 with Retry-After, even for the RIGHT password', async () => {
      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
        await login('player1@example.com', 'wrong').expect(401);
      }

      const locked = await login('player1@example.com', 'password123').expect(429);

      const retryAfter = Number(locked.headers['retry-after']);
      expect(retryAfter).toBeGreaterThan(LOGIN_WINDOW_SECONDS - 10);
      expect(retryAfter).toBeLessThanOrEqual(LOGIN_WINDOW_SECONDS);
    });

    it('a successful login resets the counter: 4 wrong, 1 right, then 4 wrong again are still 401', async () => {
      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
        await login('player1@example.com', 'wrong').expect(401);
      }
      await login('player1@example.com', 'password123').expect(200);

      for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
        await login('player1@example.com', 'wrong').expect(401);
      }
    });

    it('PLAYER1@example.com and player1@example.com share one counter (normalized login)', async () => {
      for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
        await login(i % 2 ? 'PLAYER1@example.com' : 'player1@example.com', 'wrong').expect(401);
      }

      await login('player1@example.com', 'password123').expect(429);
    });
  });

  describe('step 2b-2: Redis is down during the login (fail open)', () => {
    const login = (password: string) =>
      api(app).post('/api/v1/auth/login').send({ login: 'player1@example.com', password });

    beforeEach(async () => {
      await registerUser(app);
      redis.disconnect(); // the app's own client now fails every command at once
    });

    afterEach(async () => {
      await redis.connect(); // back for the next tests
    });

    it('the right password still logs in (200), a wrong one is a plain 401, never a 500', async () => {
      await login('password123').expect(200);
      await login('wrong').expect(401);
    });
  });
});
