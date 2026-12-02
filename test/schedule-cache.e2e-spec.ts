import { INestApplication } from '@nestjs/common';
import { Redis } from 'ioredis';
import { DataSource, Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { ClubOpeningHours } from '@/modules/clubs/entities/club-opening-hours.entity';
import { SCHEDULE_CACHE_TTL_SECONDS, scheduleCacheKey } from '@/modules/clubs/schedule-cache';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';

type Created = { id: string };
type Schedule = {
  timezone: string;
  hours: { weekday: number; opensAt: string; closesAt: string }[];
};

// The schedule cache against a real Redis (test database 1) and a real PostgreSQL.
describe('Club schedule cache (e2e)', () => {
  let app: INestApplication;
  let redis: Redis;
  let hours: Repository<ClubOpeningHours>;
  let admin: string;
  let clubId: string;

  const schedule = (id = clubId) =>
    api(app).get(`/api/v1/clubs/${id}/schedule`).set('Authorization', `Bearer ${admin}`);

  beforeAll(async () => {
    app = await createTestApp();
    redis = app.get<Redis>(REDIS);
    hours = app.get(DataSource).getRepository(ClubOpeningHours);
  });

  beforeEach(async () => {
    await resetDatabase(app); // also empties Redis
    admin = await loginAsSuperadmin(app);
    const club = await api(app)
      .post('/api/v1/admin/clubs')
      .set('Authorization', `Bearer ${admin}`)
      .send({ name: 'Carambol', address: 'Kyiv', lat: 50.45, lng: 30.52, hourlyRateCents: 0 })
      .expect(201);
    clubId = (club.body as Created).id;
    await api(app)
      .put(`/api/v1/admin/clubs/${clubId}/schedule/hours/1`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ opensAt: '10:00', closesAt: '22:00' })
      .expect(200);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 3a: reading through the cache', () => {
    it('the first read stores the schedule as JSON, with a lifetime', async () => {
      const res = await schedule().expect(200);

      const cached = await redis.get(scheduleCacheKey(clubId));
      expect(cached).not.toBeNull();
      expect(JSON.parse(cached as string)).toEqual(res.body);
      const ttl = await redis.ttl(scheduleCacheKey(clubId));
      expect(ttl).toBeGreaterThan(SCHEDULE_CACHE_TTL_SECONDS - 10);
      expect(ttl).toBeLessThanOrEqual(SCHEDULE_CACHE_TTL_SECONDS);
    });

    it('the second read comes from Redis, not PostgreSQL (a change made behind the API is not seen)', async () => {
      await schedule().expect(200);
      // Change the row directly in the database, bypassing the service (so nothing deletes the key).
      await hours.update({ clubId, weekday: 1 }, { opensAt: '12:00' });

      const res = await schedule().expect(200);

      expect((res.body as Schedule).hours[0].opensAt).toBe('10:00'); // the cached copy
    });

    it('an unknown club is a 404 and nothing is cached', async () => {
      await schedule('00000000-0000-4000-8000-000000000000').expect(404);

      expect(await redis.keys('club-schedule:*')).toEqual([]);
    });

    it('Redis down: the schedule is read from PostgreSQL (200, the right data), never a 500', async () => {
      redis.disconnect();
      try {
        const res = await schedule().expect(200);
        expect((res.body as Schedule).hours[0]).toMatchObject({
          opensAt: '10:00',
          closesAt: '22:00',
        });
      } finally {
        await redis.connect();
      }
    });
  });

  describe('step 3b: every write drops the cached copy', () => {
    const asAdmin = (req: ReturnType<ReturnType<typeof api>['put']>) =>
      req.set('Authorization', `Bearer ${admin}`);
    const cached = async () => (await redis.exists(scheduleCacheKey(clubId))) === 1;
    const warmUp = async () => {
      await schedule().expect(200);
      expect(await cached()).toBe(true);
    };

    it('changing the hours: the key is gone and the next read shows the NEW hours', async () => {
      await warmUp();

      await asAdmin(api(app).put(`/api/v1/admin/clubs/${clubId}/schedule/hours/1`))
        .send({ opensAt: '12:00', closesAt: '22:00' })
        .expect(200);

      expect(await cached()).toBe(false);
      const res = await schedule().expect(200);
      expect((res.body as Schedule).hours[0].opensAt).toBe('12:00');
    });

    it('removing the hours of a day drops it', async () => {
      await warmUp();
      await asAdmin(api(app).delete(`/api/v1/admin/clubs/${clubId}/schedule/hours/1`)).expect(204);
      expect(await cached()).toBe(false);
    });

    it('setting and removing an exception both drop it', async () => {
      await warmUp();
      await asAdmin(api(app).put(`/api/v1/admin/clubs/${clubId}/schedule/exceptions/2030-01-07`))
        .send({ closed: true })
        .expect(200);
      expect(await cached()).toBe(false);

      await warmUp();
      await asAdmin(
        api(app).delete(`/api/v1/admin/clubs/${clubId}/schedule/exceptions/2030-01-07`),
      ).expect(204);
      expect(await cached()).toBe(false);
    });

    it('changing the club time zone drops it (the time zone is part of the schedule)', async () => {
      await warmUp();

      await asAdmin(api(app).patch(`/api/v1/admin/clubs/${clubId}`))
        .send({ timezone: 'Europe/London' })
        .expect(200);

      expect(await cached()).toBe(false);
      expect(((await schedule().expect(200)).body as Schedule).timezone).toBe('Europe/London');
    });

    it('deleting the club drops it: the schedule of a deleted club is a 404, not a cached copy', async () => {
      await warmUp();

      await asAdmin(api(app).delete(`/api/v1/admin/clubs/${clubId}`)).expect(204);

      expect(await cached()).toBe(false);
      await schedule().expect(404);
    });

    it('a booking right after a change of hours is checked against the NEW hours', async () => {
      const room = await asAdmin(api(app).post(`/api/v1/admin/clubs/${clubId}/rooms`))
        .send({ name: 'Main hall', widthCm: 3000, lengthCm: 3000 })
        .expect(201);
      const table = await asAdmin(api(app).post('/api/v1/admin/tables'))
        .send({
          roomId: (room.body as Created).id,
          number: 1,
          type: 'pool',
          lengthCm: 300,
          widthCm: 150,
          x: 500,
          y: 500,
        })
        .expect(201);
      const player = await registerUser(app);
      await warmUp(); // Monday 10:00-22:00 is cached

      await asAdmin(api(app).put(`/api/v1/admin/clubs/${clubId}/schedule/hours/1`))
        .send({ opensAt: '12:00', closesAt: '22:00' })
        .expect(200);

      // Monday 7 January 2030, 10:30 in Kyiv: open by the OLD hours, closed by the new ones.
      await api(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${player.accessToken}`)
        .send({
          tableIds: [(table.body as Created).id],
          startsAt: '2030-01-07T10:30:00+02:00',
          endsAt: '2030-01-07T11:30:00+02:00',
        })
        .expect(400);
    });

    it('Redis down during a write: the change is still saved (200), never a 500', async () => {
      redis.disconnect();
      try {
        await asAdmin(api(app).put(`/api/v1/admin/clubs/${clubId}/schedule/hours/2`))
          .send({ opensAt: '10:00', closesAt: '22:00' })
          .expect(200);
      } finally {
        await redis.connect();
      }
    });
  });
});
