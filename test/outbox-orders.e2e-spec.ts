import { INestApplication } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { Order } from '@/modules/orders/entities/order.entity';
import { OrdersService } from '@/modules/orders/orders.service';
import { PaymentStatus } from '@/modules/orders/payments/payment-status.enum';
import { Payment } from '@/modules/orders/payments/payment.entity';
import { OrderStatus } from '@/modules/orders/types/order-status.enum';
import { FakePaymentGateway } from './utils/fake-payment-gateway';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';

type Created = { id: string };
type BookingBody = { orders: { id: string }[] };

// Monday 7 January 2030 (Kyiv is UTC+2 in winter): the club works 10:00-22:00.
const at = (time: string) => `2030-01-07T${time}:00+02:00`;

// Lesson 23, step 2: the "please notify" row is written in the SAME transaction as the booking change,
// so the booking and the event appear together or not at all.
describe('Outbox: booking events (e2e)', () => {
  let app: INestApplication;
  let events: Repository<OutboxEvent>;
  let orders: Repository<Order>;
  let payments: Repository<Payment>;
  let gateway: FakePaymentGateway;
  let adminToken: string;
  let player: { accessToken: string; user: { id: string } };

  const adminPost = async (url: string, body: object) =>
    (await api(app).post(url).set('Authorization', `Bearer ${adminToken}`).send(body).expect(201))
      .body as Created;

  const book = (tableIds: string[], startsAt: string, endsAt: string) =>
    api(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${player.accessToken}`)
      .send({ tableIds, startsAt, endsAt });

  // A club with the given hourly rate (0 = free), open on Mondays, with two tables.
  const clubWithTables = async (hourlyRateCents: number) => {
    const club = await adminPost('/api/v1/admin/clubs', {
      name: `Club ${hourlyRateCents}`,
      address: 'Kyiv',
      lat: 50.45,
      lng: 30.52,
      hourlyRateCents,
    });
    await api(app)
      .put(`/api/v1/admin/clubs/${club.id}/schedule/hours/1`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ opensAt: '10:00', closesAt: '22:00' })
      .expect(200);
    const room = await adminPost(`/api/v1/admin/clubs/${club.id}/rooms`, {
      name: 'Main hall',
      widthCm: 3000,
      lengthCm: 3000,
    });
    const ids: string[] = [];
    for (const number of [1, 2]) {
      const table = await adminPost('/api/v1/admin/tables', {
        roomId: room.id,
        number,
        type: 'pool',
        lengthCm: 300,
        widthCm: 150,
        x: 500 * number,
        y: 500,
      });
      ids.push(table.id);
    }
    return ids;
  };

  beforeAll(async () => {
    gateway = new FakePaymentGateway();
    app = await createTestApp({ paymentGateway: gateway });
    const dataSource = app.get(DataSource);
    events = dataSource.getRepository(OutboxEvent);
    orders = dataSource.getRepository(Order);
    payments = dataSource.getRepository(Payment);
  });

  beforeEach(async () => {
    gateway.reset();
    await resetDatabase(app);
    adminToken = await loginAsSuperadmin(app);
    player = await registerUser(app);
    await events.clear(); // registration writes its own account events (lesson 25): start with an empty outbox
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 2a: a booking becomes reserved', () => {
    it('a free booking of two tables writes ONE order.reserved event with both order ids', async () => {
      const [tableA, tableB] = await clubWithTables(0);
      const before = Date.now();

      const res = await book([tableA, tableB], at('12:00'), at('14:00')).expect(201);

      const ids = (res.body as BookingBody).orders.map((order) => order.id);
      const all = await events.find();
      expect(all).toHaveLength(1);
      const [event] = all;
      expect(event.type).toBe(OutboxEventType.OrderReserved);
      expect(event.payload).toEqual({
        userId: player.user.id,
        orderIds: expect.arrayContaining(ids) as unknown,
      });
      expect(event.payload.orderIds).toHaveLength(2);
      // Waiting to be sent, right now.
      expect(event).toMatchObject({ sentAt: null, failedAt: null, attempts: 0 });
      expect(event.nextAttemptAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(event.nextAttemptAt.getTime()).toBeGreaterThan(before - 5_000);
    });

    it('a booking that fails (409) leaves NO event: it is rolled back with the orders', async () => {
      const [tableA, tableB] = await clubWithTables(0);
      await book([tableB], at('12:00'), at('14:00')).expect(201); // one event

      await book([tableA, tableB], at('12:00'), at('14:00')).expect(409);

      expect(await events.count()).toBe(1);
      expect(await orders.countBy({ tableId: tableA })).toBe(0);
    });

    it('a PAID booking writes no event yet: it is pending, not reserved', async () => {
      const [tableA] = await clubWithTables(1000);

      await book([tableA], at('12:00'), at('14:00')).expect(201);

      expect(await events.count()).toBe(0);
    });

    it('the payment confirmation writes ONE order.reserved event for the orders of that payment', async () => {
      const [tableA, tableB] = await clubWithTables(1000);
      const res = await book([tableA, tableB], at('12:00'), at('14:00')).expect(201);
      const ids = (res.body as BookingBody).orders.map((order) => order.id);
      const payment = await payments.findOneByOrFail({ userId: player.user.id });

      const result = await app
        .get(OrdersService)
        .confirmPayment(payment.stripePaymentIntentId as string);

      expect(result).toBe('confirmed');
      const all = await events.find();
      expect(all).toHaveLength(1);
      expect(all[0].type).toBe(OutboxEventType.OrderReserved);
      expect(all[0].payload).toEqual({
        userId: player.user.id,
        orderIds: expect.arrayContaining(ids) as unknown,
      });
      expect(all[0].payload.orderIds).toHaveLength(2);
    });

    it('the same confirmation delivered twice writes the event only once', async () => {
      const [tableA] = await clubWithTables(1000);
      await book([tableA], at('12:00'), at('14:00')).expect(201);
      const payment = await payments.findOneByOrFail({ userId: player.user.id });
      const service = app.get(OrdersService);

      await service.confirmPayment(payment.stripePaymentIntentId as string);
      const second = await service.confirmPayment(payment.stripePaymentIntentId as string);

      expect(second).toBe('duplicate');
      expect(await events.count()).toBe(1);
    });

    it('a LATE payment (already expired, money refunded) writes no order.reserved event', async () => {
      const [tableA] = await clubWithTables(1000);
      await book([tableA], at('12:00'), at('14:00')).expect(201);
      const payment = await payments.findOneByOrFail({ userId: player.user.id });
      await payments.update(payment.id, { status: PaymentStatus.EXPIRED });
      await orders.update({ paymentId: payment.id }, { status: OrderStatus.CANCELLED });

      const result = await app
        .get(OrdersService)
        .confirmPayment(payment.stripePaymentIntentId as string);

      expect(result).toBe('refunded');
      expect(await events.countBy({ type: OutboxEventType.OrderReserved })).toBe(0);
    });
  });

  describe('step 2b: a reserved booking is cancelled', () => {
    const cancel = (id: string, token: string) =>
      api(app).patch(`/api/v1/orders/${id}/cancel`).set('Authorization', `Bearer ${token}`);
    const cancelledEvents = () => events.findBy({ type: OutboxEventType.OrderCancelled });

    it('the owner cancels ONE table of two: one order.cancelled event with that order only', async () => {
      const [tableA, tableB] = await clubWithTables(0);
      const res = await book([tableA, tableB], at('12:00'), at('14:00')).expect(201);
      const [first] = (res.body as BookingBody).orders;

      await cancel(first.id, player.accessToken).expect(200);

      const all = await cancelledEvents();
      expect(all).toHaveLength(1);
      expect(all[0].payload).toEqual({ userId: player.user.id, orderIds: [first.id] });
      expect(all[0]).toMatchObject({ sentAt: null, failedAt: null, attempts: 0 });
    });

    it('an admin cancels: the event is for the OWNER of the booking, not for the admin', async () => {
      const [tableA] = await clubWithTables(0);
      const res = await book([tableA], at('12:00'), at('14:00')).expect(201);
      const [order] = (res.body as BookingBody).orders;

      await cancel(order.id, adminToken).expect(200);

      const all = await cancelledEvents();
      expect(all).toHaveLength(1);
      expect(all[0].payload).toEqual({ userId: player.user.id, orderIds: [order.id] });
    });

    it('a second cancellation (409) writes no second event', async () => {
      const [tableA] = await clubWithTables(0);
      const res = await book([tableA], at('12:00'), at('14:00')).expect(201);
      const [order] = (res.body as BookingBody).orders;
      await cancel(order.id, player.accessToken).expect(200);

      await cancel(order.id, player.accessToken).expect(409);

      expect(await cancelledEvents()).toHaveLength(1);
    });

    it('two simultaneous cancellations: one 200, one 409, exactly ONE event', async () => {
      const [tableA] = await clubWithTables(0);
      const res = await book([tableA], at('12:00'), at('14:00')).expect(201);
      const [order] = (res.body as BookingBody).orders;

      const results = await Promise.all([
        cancel(order.id, player.accessToken),
        cancel(order.id, player.accessToken),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await cancelledEvents()).toHaveLength(1);
    });

    it('a paid booking: the refund fails (503) -> no event and still reserved; the retry writes one', async () => {
      const [tableA] = await clubWithTables(1000);
      const res = await book([tableA], at('12:00'), at('14:00')).expect(201);
      const [order] = (res.body as BookingBody).orders;
      const payment = await payments.findOneByOrFail({ userId: player.user.id });
      await app.get(OrdersService).confirmPayment(payment.stripePaymentIntentId as string);
      gateway.failRefund = true;

      await cancel(order.id, player.accessToken).expect(503);

      expect(await cancelledEvents()).toHaveLength(0);
      expect((await orders.findOneByOrFail({ id: order.id })).status).toBe(OrderStatus.RESERVED);

      gateway.failRefund = false;
      await cancel(order.id, player.accessToken).expect(200);
      expect(await cancelledEvents()).toHaveLength(1);
    });
  });

  describe('step 2c: the cron job expires unpaid bookings', () => {
    const NOW = new Date('2030-01-01T10:00:00Z');
    const PAST = new Date('2030-01-01T09:00:00Z');
    const expiredEvents = () => events.findBy({ type: OutboxEventType.PaymentExpired });

    const bookAs = async (token: string, tableIds: string[], time: string) => {
      const res = await api(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({ tableIds, startsAt: at(time), endsAt: at(`${Number(time.slice(0, 2)) + 1}:00`) })
        .expect(201);
      return (res.body as BookingBody).orders.map((order) => order.id);
    };
    // Every pending payment is already past its window.
    const everyPaymentIsLate = () =>
      payments.update({ status: PaymentStatus.PENDING }, { expiresAt: PAST });

    it('two users, two unpaid bookings: one payment.expired event per payment, each for its own user', async () => {
      const [tableA, tableB] = await clubWithTables(1000);
      const other = await registerUser(app, {
        userName: 'player2',
        email: 'player2@example.com',
        phone: '+380671110002',
      });
      const mine = await bookAs(player.accessToken, [tableA], '12:00');
      const theirs = await bookAs(other.accessToken, [tableB], '12:00');
      await everyPaymentIsLate();

      const count = await app.get(OrdersService).cancelExpiredUnpaid(NOW);

      expect(count).toBe(2);
      const all = await expiredEvents();
      expect(all.map((event) => event.payload)).toEqual(
        expect.arrayContaining([
          { userId: player.user.id, orderIds: mine },
          { userId: other.user.id, orderIds: theirs },
        ]),
      );
      expect(all).toHaveLength(2);
    });

    it('one payment for two tables: ONE event with both orders', async () => {
      const [tableA, tableB] = await clubWithTables(1000);
      const ids = await bookAs(player.accessToken, [tableA, tableB], '12:00');
      await everyPaymentIsLate();

      await app.get(OrdersService).cancelExpiredUnpaid(NOW);

      const all = await expiredEvents();
      expect(all).toHaveLength(1);
      expect(all[0].payload).toEqual({
        userId: player.user.id,
        orderIds: expect.arrayContaining(ids) as unknown,
      });
      expect(all[0].payload.orderIds).toHaveLength(2);
    });

    it('nothing is late: no events and no error (an empty batch is fine)', async () => {
      const [tableA] = await clubWithTables(1000);
      await bookAs(player.accessToken, [tableA], '12:00'); // its window is still open right now

      await expect(app.get(OrdersService).cancelExpiredUnpaid(new Date())).resolves.toBe(0);

      expect(await events.count()).toBe(0);
    });

    it('a paid (succeeded) payment is not expired and writes no payment.expired event', async () => {
      const [tableA] = await clubWithTables(1000);
      await bookAs(player.accessToken, [tableA], '12:00');
      const payment = await payments.findOneByOrFail({ userId: player.user.id });
      await app.get(OrdersService).confirmPayment(payment.stripePaymentIntentId as string);
      await everyPaymentIsLate();

      await app.get(OrdersService).cancelExpiredUnpaid(NOW);

      expect(await expiredEvents()).toHaveLength(0);
    });

    it('two copies of the job at the same moment: still ONE event per payment', async () => {
      const [tableA, tableB] = await clubWithTables(1000);
      await bookAs(player.accessToken, [tableA], '12:00');
      await bookAs(player.accessToken, [tableB], '12:00');
      await everyPaymentIsLate();
      const service = app.get(OrdersService);

      await Promise.all([service.cancelExpiredUnpaid(NOW), service.cancelExpiredUnpaid(NOW)]);

      expect(await expiredEvents()).toHaveLength(2);
    });
  });

  describe('step 2d: a late payment is refunded', () => {
    const refundedEvents = () => events.findBy({ type: OutboxEventType.PaymentRefunded });

    // A paid booking of two tables whose payment window is over: the cron job already cancelled it.
    const expiredBooking = async () => {
      const [tableA, tableB] = await clubWithTables(1000);
      const res = await book([tableA, tableB], at('12:00'), at('14:00')).expect(201);
      const ids = (res.body as BookingBody).orders.map((order) => order.id);
      const payment = await payments.findOneByOrFail({ userId: player.user.id });
      await payments.update(payment.id, { status: PaymentStatus.EXPIRED });
      await orders.update({ paymentId: payment.id }, { status: OrderStatus.CANCELLED });
      return { ids, payment, intentId: payment.stripePaymentIntentId as string };
    };

    it('the money is given back: ONE payment.refunded event with the user and the orders of that payment', async () => {
      const { ids, payment, intentId } = await expiredBooking();

      await expect(app.get(OrdersService).confirmPayment(intentId)).resolves.toBe('refunded');

      expect((await payments.findOneByOrFail({ id: payment.id })).status).toBe(
        PaymentStatus.REFUNDED,
      );
      const all = await refundedEvents();
      expect(all).toHaveLength(1);
      expect(all[0].payload).toEqual({
        userId: player.user.id,
        orderIds: expect.arrayContaining(ids) as unknown,
      });
      expect(all[0].payload.orderIds).toHaveLength(2);
    });

    it('the refund fails: no event and the payment stays expired; the retry writes ONE event', async () => {
      const { intentId } = await expiredBooking();
      const service = app.get(OrdersService);
      gateway.failRefund = true;

      await expect(service.confirmPayment(intentId)).rejects.toThrow();
      expect(await refundedEvents()).toHaveLength(0);

      gateway.failRefund = false;
      await expect(service.confirmPayment(intentId)).resolves.toBe('refunded');
      expect(await refundedEvents()).toHaveLength(1);
    });

    it('the same late event delivered twice AT ONCE: one refund recorded, exactly ONE event', async () => {
      const { payment, intentId } = await expiredBooking();
      const service = app.get(OrdersService);

      const results = await Promise.all([
        service.confirmPayment(intentId),
        service.confirmPayment(intentId),
      ]);

      // Both may have called Stripe (the shared idempotency key makes that one refund there),
      // but only one of them wins the expired -> refunded change in OUR database.
      expect(results.sort()).toEqual(['duplicate', 'refunded']);
      expect((await payments.findOneByOrFail({ id: payment.id })).status).toBe(
        PaymentStatus.REFUNDED,
      );
      expect(await refundedEvents()).toHaveLength(1);
    });

    it('delivered again later (already refunded): duplicate, no second event', async () => {
      const { intentId } = await expiredBooking();
      const service = app.get(OrdersService);
      await service.confirmPayment(intentId);

      await expect(service.confirmPayment(intentId)).resolves.toBe('duplicate');

      expect(await refundedEvents()).toHaveLength(1);
    });
  });
});
