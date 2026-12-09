import { INestApplication } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { MembershipInvoice } from '@/modules/memberships/entities/membership-invoice.entity';
import { Membership } from '@/modules/memberships/entities/membership.entity';
import { MembershipStatus } from '@/modules/memberships/types/membership-status.enum';
import { Order } from '@/modules/orders/entities/order.entity';
import { OrderStatus } from '@/modules/orders/types/order-status.enum';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';

type Created = { id: string };
type RevenueDay = { day: string; revenueCents: number; bookings: number };
type TableLoad = { number: number; hours: number; sharePercent: number; place: number };

// The revenue report against a real PostgreSQL: the SQL itself (JOINs, GROUP BY, time zones) is what
// is tested here, a fake repository could not run it. Bookings are written straight into the table.
describe('Reports: revenue by day (e2e)', () => {
  let app: INestApplication;
  let orders: Repository<Order>;
  let admin: string;
  let player: string;
  let userId: string;

  const adminPost = async (url: string, body: object) =>
    (await api(app).post(url).set('Authorization', `Bearer ${admin}`).send(body).expect(201))
      .body as Created;

  // A club (Kyiv by default) with one room and `count` tables; returns the club id and the table ids.
  const clubWithTables = async (name: string, count: number, timezone = 'Europe/Kyiv') => {
    const club = await adminPost('/api/v1/admin/clubs', {
      name,
      address: 'Kyiv',
      lat: 50.45,
      lng: 30.52,
      timezone,
    });
    const room = await adminPost(`/api/v1/admin/clubs/${club.id}/rooms`, {
      name: 'Main hall',
      widthCm: 3000,
      lengthCm: 3000,
    });
    const tables: string[] = [];
    for (let number = 1; number <= count; number++) {
      const table = await adminPost('/api/v1/admin/tables', {
        roomId: room.id,
        number,
        type: 'pool',
        lengthCm: 300,
        widthCm: 150,
        x: 500 * number,
        y: 500,
      });
      tables.push(table.id);
    }
    return { clubId: club.id, tables };
  };

  const booking = (
    tableId: string,
    startsAt: string,
    endsAt: string,
    status: OrderStatus,
    priceCents: number,
  ) =>
    orders.insert({
      userId,
      tableId,
      startsAt: new Date(startsAt),
      endsAt: new Date(endsAt),
      status,
      priceCents,
    });

  const revenue = (clubId: string, from: string, to: string, token: string | null = admin) => {
    const req = api(app).get(`/api/v1/admin/clubs/${clubId}/reports/revenue`).query({ from, to });
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  beforeAll(async () => {
    app = await createTestApp();
    orders = app.get(DataSource).getRepository(Order);
  });

  beforeEach(async () => {
    await resetDatabase(app);
    admin = await loginAsSuperadmin(app);
    const user = await registerUser(app);
    player = user.accessToken;
    userId = user.user.id;
  });

  afterAll(async () => {
    await app.close();
  });

  // The same six bookings as in learn/revenue-by-day.sql (Kyiv is UTC+2 in January).
  // Table 4 has no bookings at all: an idle table.
  const seedKyiv = async () => {
    const { clubId, tables } = await clubWithTables('Carambol', 4);
    const [t1, t2, t3] = tables;
    await booking(t1, '2030-01-07T10:00Z', '2030-01-07T12:00Z', OrderStatus.FINISHED, 2000);
    await booking(t2, '2030-01-07T15:00Z', '2030-01-07T16:30Z', OrderStatus.RESERVED, 1500);
    await booking(t1, '2030-01-07T22:30Z', '2030-01-07T23:30Z', OrderStatus.RESERVED, 1000); // 00:30 on the 8th in Kyiv
    await booking(t2, '2030-01-08T12:00Z', '2030-01-08T14:00Z', OrderStatus.CANCELLED, 2000);
    await booking(t3, '2030-01-08T13:00Z', '2030-01-08T14:30Z', OrderStatus.PENDING, 1500);
    await booking(t3, '2030-01-09T10:00Z', '2030-01-09T13:00Z', OrderStatus.FINISHED, 3000);
    return clubId;
  };

  describe('step 2: the SQL inside the application', () => {
    it('money kept per LOCAL day of the club: reserved and finished only; numbers are numbers', async () => {
      const clubId = await seedKyiv();

      const res = await revenue(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect(res.body).toEqual([
        { day: '2030-01-07', revenueCents: 3500, bookings: 2 },
        { day: '2030-01-08', revenueCents: 1000, bookings: 1 }, // the 22:30Z booking belongs here
        { day: '2030-01-09', revenueCents: 3000, bookings: 1 },
      ]);
    });

    it('both ends of the period are included, days outside are not', async () => {
      const clubId = await seedKyiv();

      const res = await revenue(clubId, '2030-01-08', '2030-01-08').expect(200);

      expect(res.body as RevenueDay[]).toEqual([
        { day: '2030-01-08', revenueCents: 1000, bookings: 1 },
      ]);
    });

    it('bookings of another club are not counted', async () => {
      const clubId = await seedKyiv();
      const other = await clubWithTables('Other club', 1);
      await booking(
        other.tables[0],
        '2030-01-07T10:00Z',
        '2030-01-07T12:00Z',
        OrderStatus.FINISHED,
        9999,
      );

      const res = await revenue(clubId, '2030-01-07', '2030-01-07').expect(200);

      expect(res.body).toEqual([{ day: '2030-01-07', revenueCents: 3500, bookings: 2 }]);
    });

    it("the club's OWN time zone decides the day (London is UTC+0 in January)", async () => {
      const { clubId, tables } = await clubWithTables('London club', 1, 'Europe/London');
      await booking(
        tables[0],
        '2030-01-07T22:30Z',
        '2030-01-07T23:30Z',
        OrderStatus.FINISHED,
        1000,
      );

      const res = await revenue(clubId, '2030-01-07', '2030-01-08').expect(200);

      expect(res.body).toEqual([{ day: '2030-01-07', revenueCents: 1000, bookings: 1 }]);
    });

    it('a period without revenue is an empty list', async () => {
      const clubId = await seedKyiv();

      await revenue(clubId, '2031-01-01', '2031-01-31').expect(200, []);
    });
  });

  describe('step 3: table load (hours, share, place)', () => {
    const load = (clubId: string, from: string, to: string) =>
      api(app)
        .get(`/api/v1/admin/clubs/${clubId}/reports/tables`)
        .query({ from, to })
        .set('Authorization', `Bearer ${admin}`);

    it('every table, busiest first; a tie shares the place (RANK); the idle table is 0, last', async () => {
      const clubId = await seedKyiv();

      const res = await load(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect(res.body).toEqual([
        { number: 1, hours: 3, sharePercent: 40, place: 1 },
        { number: 3, hours: 3, sharePercent: 40, place: 1 }, // the tie: ordered by number
        { number: 2, hours: 1.5, sharePercent: 20, place: 3 },
        { number: 4, hours: 0, sharePercent: 0, place: 4 }, // not null, not first
      ]);
    });

    it('the period is in LOCAL days: on the 8th only the 00:30 booking of table 1 counts', async () => {
      const clubId = await seedKyiv();

      const res = await load(clubId, '2030-01-08', '2030-01-08').expect(200);

      expect((res.body as TableLoad[])[0]).toEqual({
        number: 1,
        hours: 1,
        sharePercent: 100,
        place: 1,
      });
      expect((res.body as TableLoad[]).slice(1).map((row) => row.hours)).toEqual([0, 0, 0]);
    });

    it('a period nobody booked: all tables with 0 hours and 0% (never null), all first', async () => {
      const clubId = await seedKyiv();

      const res = await load(clubId, '2031-01-01', '2031-01-31').expect(200);

      expect(res.body).toEqual(
        [1, 2, 3, 4].map((number) => ({ number, hours: 0, sharePercent: 0, place: 1 })),
      );
    });

    it('tables of another club are not listed and do not change the share', async () => {
      const clubId = await seedKyiv();
      const other = await clubWithTables('Other club', 1);
      await booking(
        other.tables[0],
        '2030-01-07T10:00Z',
        '2030-01-07T20:00Z',
        OrderStatus.FINISHED,
        9999,
      );

      const res = await load(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect((res.body as TableLoad[]).map((row) => [row.number, row.sharePercent])).toEqual([
        [1, 40],
        [3, 40],
        [2, 20],
        [4, 0],
      ]);
    });

    it('an unknown club is a 404, from after to is a 400', async () => {
      await load('00000000-0000-4000-8000-000000000000', '2030-01-07', '2030-01-09').expect(404);
      const clubId = await seedKyiv();
      await load(clubId, '2030-01-09', '2030-01-07').expect(400);
    });
  });

  describe('step 4: the revenue as a CSV file', () => {
    const csv = (clubId: string, from: string, to: string, token: string | null = admin) => {
      const req = api(app)
        .get(`/api/v1/admin/clubs/${clubId}/reports/revenue/csv`)
        .query({ from, to });
      return token ? req.set('Authorization', `Bearer ${token}`) : req;
    };

    it('a CSV download: text/csv in UTF-8, saved under a file name with the period', async () => {
      const clubId = await seedKyiv();

      const res = await csv(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect(res.headers['content-type']).toMatch(/^text\/csv; charset=utf-8/);
      expect(res.headers['content-disposition']).toBe(
        'attachment; filename="revenue-2030-01-07_2030-01-09.csv"',
      );
    });

    it('the same rows as the JSON report: a header line, then one line per local day', async () => {
      const clubId = await seedKyiv();

      const res = await csv(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect(res.text).toBe(
        '﻿day,revenueCents,bookings\r\n' +
          '2030-01-07,3500,2\r\n2030-01-08,1000,1\r\n2030-01-09,3000,1\r\n',
      );
    });

    it('a period without revenue: only the header line', async () => {
      const clubId = await seedKyiv();

      const res = await csv(clubId, '2031-01-01', '2031-01-31').expect(200);

      expect(res.text).toBe('﻿day,revenueCents,bookings\r\n');
    });

    it('errors stay JSON errors, not CSV files: 404, 400, 403, 401', async () => {
      const clubId = await seedKyiv();

      const notFound = await csv(
        '00000000-0000-4000-8000-000000000000',
        '2030-01-07',
        '2030-01-09',
      ).expect(404);
      expect(notFound.headers['content-type']).toMatch(/^application\/json/);
      expect(notFound.headers['content-disposition']).toBeUndefined();

      await csv(clubId, '2030-01-09', '2030-01-07').expect(400);
      await csv(clubId, 'yesterday', '2030-01-09').expect(400);
      await csv(clubId, '2030-01-07', '2030-01-09', player).expect(403);
      await csv(clubId, '2030-01-07', '2030-01-09', null).expect(401);
    });
  });

  describe('the request itself (ready, not part of the task)', () => {
    it('an unknown club is a 404', async () => {
      await revenue('00000000-0000-4000-8000-000000000000', '2030-01-07', '2030-01-09').expect(404);
    });

    it('from after to is a 400', async () => {
      const clubId = await seedKyiv();
      await revenue(clubId, '2030-01-09', '2030-01-07').expect(400);
    });

    it.each([
      ['not a date', 'yesterday'],
      ['a moment instead of a day', '2030-01-07T00:00:00Z'],
      ['an SQL injection attempt', "2030-01-07' OR '1'='1"],
    ])('%s in the period is a 400', async (_, from) => {
      const clubId = await seedKyiv();
      await revenue(clubId, from, '2030-01-09').expect(400);
    });

    it('only admins: a player gets 403, without a token 401', async () => {
      const clubId = await seedKyiv();
      await revenue(clubId, '2030-01-07', '2030-01-09', player).expect(403);
      await revenue(clubId, '2030-01-07', '2030-01-09', null).expect(401);
    });
  });
  describe('lesson 22b step 2e: membership revenue by local day', () => {
    const report = (clubId: string, from: string, to: string, token: string | null = admin) => {
      const req = api(app)
        .get(`/api/v1/admin/clubs/${clubId}/reports/memberships`)
        .query({ from, to });
      return token ? req.set('Authorization', `Bearer ${token}`) : req;
    };
    let invoiceNo = 0;
    // A membership of the user in the club (null: bought before plans had clubs) and its paid invoices.
    const memberOf = (clubId: string | null) =>
      app
        .get(DataSource)
        .getRepository(Membership)
        .save({ userId, clubId, status: MembershipStatus.ACTIVE });
    const paid = (membershipId: string, paidAt: string, amountCents: number) => {
      invoiceNo += 1;
      return app
        .get(DataSource)
        .getRepository(MembershipInvoice)
        .save({
          stripeInvoiceId: `in_${invoiceNo}`,
          membershipId,
          amountCents,
          periodStart: new Date(paidAt),
          periodEnd: new Date(new Date(paidAt).getTime() + 30 * 24 * 3600 * 1000),
          paidAt: new Date(paidAt),
        });
    };

    it('the money per LOCAL day of the club (22:30Z in January is the next day in Kyiv)', async () => {
      const { clubId } = await clubWithTables('Carambol', 1);
      const a = await memberOf(clubId);
      await paid(a.id, '2030-01-07T10:00Z', 3000);
      await paid(a.id, '2030-01-07T12:00Z', 4000); // another invoice the same day
      await paid(a.id, '2030-01-07T22:30Z', 5000); // 00:30 on the 8th in Kyiv
      await paid(a.id, '2030-01-09T10:00Z', 0); // a 100% coupon: an invoice, no money

      const res = await report(clubId, '2030-01-07', '2030-01-09').expect(200);

      expect(res.body).toEqual([
        { day: '2030-01-07', revenueCents: 7000, invoices: 2 },
        { day: '2030-01-08', revenueCents: 5000, invoices: 1 },
        { day: '2030-01-09', revenueCents: 0, invoices: 1 },
      ]);
    });

    it('both ends included; other clubs and memberships without a club are not counted', async () => {
      const { clubId } = await clubWithTables('Carambol', 1);
      const other = await clubWithTables('Other club', 1);
      const own = await memberOf(clubId); // one live membership per user and club
      await paid(own.id, '2030-01-08T10:00Z', 3000);
      await paid((await memberOf(other.clubId)).id, '2030-01-08T10:00Z', 9999);
      await paid((await memberOf(null)).id, '2030-01-08T10:00Z', 8888);
      await paid(own.id, '2030-01-10T10:00Z', 1000); // after the period

      const res = await report(clubId, '2030-01-08', '2030-01-08').expect(200);

      expect(res.body).toEqual([{ day: '2030-01-08', revenueCents: 3000, invoices: 1 }]);
    });

    it('a period without invoices is []; unknown club 404, from after to 400, player 403', async () => {
      const { clubId } = await clubWithTables('Carambol', 1);

      await report(clubId, '2031-01-01', '2031-01-31').expect(200, []);
      await report('00000000-0000-4000-8000-000000000000', '2030-01-07', '2030-01-09').expect(404);
      await report(clubId, '2030-01-09', '2030-01-07').expect(400);
      await report(clubId, '2030-01-07', '2030-01-09', player).expect(403);
    });
  });
});
