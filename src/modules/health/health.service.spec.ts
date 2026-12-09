import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { HealthService } from './health.service';

// Fakes instead of real connections: here we check only what the service REPORTS when a
// dependency answers or fails. That the real Redis answers is checked in health.e2e-spec.ts.
const database = (ok: boolean) =>
  ({
    query: () => (ok ? Promise.resolve([{ '?column?': 1 }]) : Promise.reject(new Error('down'))),
  }) as unknown as DataSource;
const redis = (ok: boolean) =>
  ({
    ping: () => (ok ? Promise.resolve('PONG') : Promise.reject(new Error('Connection is closed.'))),
  }) as unknown as Redis;

describe('HealthService', () => {
  it('both up', async () => {
    const health = await new HealthService(database(true), redis(true)).check();

    expect(health).toMatchObject({ status: 'ok', database: 'up', redis: 'up' });
  });

  it('Redis down: reported as down, and the check itself does not fail (still status ok, HTTP 200)', async () => {
    const health = await new HealthService(database(true), redis(false)).check();

    expect(health).toMatchObject({ status: 'ok', database: 'up', redis: 'down' });
  });

  it('each dependency is reported on its own', async () => {
    const health = await new HealthService(database(false), redis(true)).check();

    expect(health).toMatchObject({ database: 'down', redis: 'up' });
  });
});
