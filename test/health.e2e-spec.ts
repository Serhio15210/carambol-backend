import { INestApplication } from '@nestjs/common';
import { api, createTestApp } from './utils/test-app';

describe('App wiring (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close(); // closes the database pool, otherwise Jest never exits
  });

  it('GET /api/health is version-neutral and sees the database and Redis', async () => {
    const res = await api(app).get('/api/health').expect(200);

    expect(res.body).toMatchObject({ status: 'ok', database: 'up', redis: 'up' });
  });

  it('serves feature routes under /api/v1, like production', async () => {
    await api(app).get('/api/v1/users/me').expect(401); // the route exists, a token is required
    await api(app).get('/api/users/me').expect(404); // no unversioned route
  });

  it('validates bodies with the global ValidationPipe', async () => {
    const res = await api(app).post('/api/v1/auth/register').send({ userName: 'x' }).expect(400);

    expect(Array.isArray(res.body.message)).toBe(true);
  });

  it('sends security headers and does not say what the server runs on', async () => {
    const res = await api(app).get('/api/health').expect(200);

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(res.headers['strict-transport-security']).toContain('max-age=');
  });

  describe('CORS (CORS_ORIGINS = http://localhost:5173,tauri://localhost in tests)', () => {
    const preflight = (origin: string) =>
      api(app)
        .options('/api/v1/users/me')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'PATCH')
        .set('Access-Control-Request-Headers', 'authorization,content-type');

    it('answers the preflight of an allowed origin without a token', async () => {
      const res = await preflight('http://localhost:5173').expect(204);

      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-methods']).toContain('PATCH');
      expect(res.headers['access-control-allow-headers']).toMatch(/authorization/i);
    });

    it('allows the Tauri app on macOS and Linux (tauri://localhost)', async () => {
      const res = await preflight('tauri://localhost').expect(204);

      expect(res.headers['access-control-allow-origin']).toBe('tauri://localhost');
    });

    it('lets an allowed origin read a real response', async () => {
      const res = await api(app)
        .get('/api/health')
        .set('Origin', 'http://localhost:5173')
        .expect(200);

      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers.vary).toMatch(/origin/i); // a shared cache must not reuse it for another site
    });

    it('gives a foreign origin no permission, neither on the preflight nor on the response', async () => {
      const pre = await preflight('https://evil.example');
      const res = await api(app).get('/api/health').set('Origin', 'https://evil.example');

      expect(pre.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('does not match origins loosely: another port or a look-alike host is foreign', async () => {
      for (const origin of [
        'http://localhost:5174',
        'http://localhost:5173.evil.example',
        'https://localhost:5173',
      ]) {
        const res = await api(app).get('/api/health').set('Origin', origin);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      }
    });

    it('does not allow cookies: the API authenticates with a Bearer token', async () => {
      const res = await preflight('http://localhost:5173');

      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
    });

    it('serves clients without an Origin header (curl, servers, mobile apps)', async () => {
      await api(app).get('/api/health').expect(200);
    });
  });
});
