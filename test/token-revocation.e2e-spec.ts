import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Redis } from 'ioredis';
import { REDIS } from '@/database/redis.module';
import { JwtPayload } from '@/modules/auth/types/jwt-payload.type';
import {
  TokenDenylistService,
  revokedBeforeKey,
  revokedTokenKey,
} from '@/modules/auth/token-denylist.service';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

type Tokens = { accessToken: string; refreshToken: string };

// Revoking access tokens against a real Redis (test database 1).
describe('Access token revocation (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let jwt: JwtService;

  const me = (token: string) =>
    api(app).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
  const logout = (tokens: Tokens) =>
    api(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${tokens.accessToken}`)
      .send({ refreshToken: tokens.refreshToken });
  const login = async (): Promise<Tokens> =>
    (
      await api(app)
        .post('/api/v1/auth/login')
        .send({ login: 'player1@example.com', password: 'password123' })
        .expect(200)
    ).body as Tokens;

  beforeAll(async () => {
    app = await createTestApp();
    redis = app.get<Redis>(REDIS);
    jwt = app.get(JwtService);
  });

  beforeEach(async () => {
    await resetDatabase(app);
    await registerUser(app); // player1@example.com / password123
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 4a: logout revokes the access token of this device', () => {
    it('after logout the same access token is refused (401), although it has not expired', async () => {
      const tokens = await login();
      await me(tokens.accessToken).expect(200);

      await logout(tokens).expect(204);

      await me(tokens.accessToken).expect(401);
    });

    it('the token is remembered only until it would expire by itself (TTL = exp - now)', async () => {
      const tokens = await login();
      const { jti, exp } = jwt.decode<JwtPayload>(tokens.accessToken);

      await logout(tokens).expect(204);

      const ttl = await redis.ttl(revokedTokenKey(jti as string));
      const left = (exp as number) - Math.floor(Date.now() / 1000);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(left + 1); // Redis rounds; the clock may cross a second meanwhile
      expect(ttl).toBeGreaterThanOrEqual(left - 5);
    });

    it('another device (another login) keeps working', async () => {
      const phone = await login();
      const laptop = await login();

      await logout(phone).expect(204);

      await me(laptop.accessToken).expect(200);
    });

    it('an already expired token needs no entry: nothing is stored', async () => {
      await app.get(TokenDenylistService).revoke('old-token', Math.floor(Date.now() / 1000) - 60);

      expect(await redis.exists(revokedTokenKey('old-token'))).toBe(0);
    });

    it('Redis down: a valid token still works (fail open), never a 500', async () => {
      const tokens = await login();
      redis.disconnect();
      try {
        await me(tokens.accessToken).expect(200);
      } finally {
        await redis.connect();
      }
    });
  });

  describe('step 4b: logout-all revokes every access token of the user', () => {
    const logoutAll = (token: string) =>
      api(app).post('/api/v1/auth/logout-all').set('Authorization', `Bearer ${token}`);

    it('both devices are refused after logout-all from one of them', async () => {
      const phone = await login();
      const laptop = await login();

      await logoutAll(phone.accessToken).expect(204);

      await me(phone.accessToken).expect(401);
      await me(laptop.accessToken).expect(401);
    });

    it('a login RIGHT after logout-all (even in the same second) gives a working token', async () => {
      const old = await login();
      await logoutAll(old.accessToken).expect(204);

      const fresh = await login();

      await me(fresh.accessToken).expect(200);
    });

    it('the mark is one key per user, with a lifetime', async () => {
      const tokens = await login();
      const { sub } = jwt.decode<JwtPayload>(tokens.accessToken);

      await logoutAll(tokens.accessToken).expect(204);

      expect(await redis.ttl(revokedBeforeKey(sub))).toBeGreaterThan(0);
    });

    it('another user keeps working', async () => {
      const mine = await login();
      const other = await registerUser(app, {
        userName: 'player2',
        email: 'player2@example.com',
        phone: '+380671110002',
      });

      await logoutAll(mine.accessToken).expect(204);

      await me(other.accessToken).expect(200);
    });

    it('Redis down: logout-all still logs out the refresh sessions (204), and tokens work (fail open)', async () => {
      const tokens = await login();
      redis.disconnect();
      try {
        await logoutAll(tokens.accessToken).expect(204);
        await me(tokens.accessToken).expect(200);
      } finally {
        await redis.connect();
      }
    });
  });
});
