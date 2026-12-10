import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, LessThanOrEqual, Repository } from 'typeorm';
import { MembershipsService } from '@/modules/memberships/memberships.service';
import { AuditService } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/types/audit-action.enum';
import { ClubScheduleService } from '@/modules/clubs/club-schedule.service';
import { RoomsService } from '@/modules/clubs/rooms.service';
import { BilliardTablesService } from '@/modules/tables/billiard-tables.service';
import { BilliardTableStatus } from '@/modules/tables/types/table-status.enum';
import { UserRole } from '@/modules/users/types/user-role.enum';
import { Order } from './entities/order.entity';
import { PaymentGateway } from '@/modules/payments/payment-gateway';
import { PaymentStatus } from './payments/payment-status.enum';
import { Payment } from './payments/payment.entity';
import { OrderStatus } from './types/order-status.enum';
import { OrdersService } from './orders.service';

// "Today" is 1 December 2029; the bookings below are on Monday 7 January 2030. Kyiv is UTC+2 in winter.
const NOW = new Date('2029-12-01T08:00:00Z');
const kyiv = (local: string) => new Date(`${local}:00+02:00`);

const MONDAY_10_22 = {
  timezone: 'Europe/Kyiv',
  hours: [{ weekday: 1, opensAt: '10:00', closesAt: '22:00' }],
  exceptions: [],
};

// t1 and t2 stand in room r1 of club c1, t3 in room r2 of ANOTHER club c2, tm is under repair.
const TABLES = {
  t1: { id: 't1', roomId: 'r1', number: 1, status: BilliardTableStatus.ACTIVE },
  t2: { id: 't2', roomId: 'r1', number: 2, status: BilliardTableStatus.ACTIVE },
  t3: { id: 't3', roomId: 'r2', number: 3, status: BilliardTableStatus.ACTIVE },
  tm: { id: 'tm', roomId: 'r1', number: 4, status: BilliardTableStatus.MAINTENANCE },
} as Record<string, { id: string; roomId: string; number: number; status: BilliardTableStatus }>;
const CLUB_OF_ROOM: Record<string, string> = { r1: 'c1', r2: 'c2' };
const RATE_OF_CLUB: Record<string, number> = { c1: 1000, c2: 1500 };

function setup(schedule: object = MONDAY_10_22) {
  const tables = {
    findById: jest.fn((id: string) =>
      id in TABLES
        ? Promise.resolve(TABLES[id])
        : Promise.reject(new NotFoundException(`Table ${id} not found`)),
    ),
  };
  const rooms = {
    findRoomWithClub: jest.fn((roomId: string) =>
      Promise.resolve({
        id: roomId,
        clubId: CLUB_OF_ROOM[roomId],
        club: { hourlyRateCents: RATE_OF_CLUB[CLUB_OF_ROOM[roomId]] },
      }),
    ),
  };
  const schedules = { getSchedule: jest.fn(() => Promise.resolve(schedule)) };
  const service = new OrdersService(
    {} as Repository<Order>,
    {} as DataSource,
    tables as unknown as BilliardTablesService,
    rooms as unknown as RoomsService,
    schedules as unknown as ClubScheduleService,
    {} as AuditService,
    {} as Repository<Payment>,
    {} as PaymentGateway,
    {} as ConfigService,
    {} as MembershipsService,
  );
  return { service, tables, rooms, schedules };
}

const request = (tableIds: string[], from = '2030-01-07T12:00', to = '2030-01-07T14:00') => ({
  tableIds,
  startsAt: kyiv(from),
  endsAt: kyiv(to),
});

describe('OrdersService.assertBookable (your part)', () => {
  it('accepts a good request for several tables, loads the schedule once and returns the club rate', async () => {
    const { service, schedules } = setup();

    await expect(service.assertBookable(request(['t1', 't2']), NOW)).resolves.toMatchObject({
      hourlyRateCents: 1000,
    });

    expect(schedules.getSchedule).toHaveBeenCalledTimes(1);
    expect(schedules.getSchedule).toHaveBeenCalledWith('c1');
  });

  it('a table that does not exist: 404', async () => {
    const { service } = setup();

    await expect(service.assertBookable(request(['t1', 'ghost']), NOW)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('a table under repair: 409', async () => {
    const { service } = setup();

    await expect(service.assertBookable(request(['t1', 'tm']), NOW)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('tables of different clubs: 400, and the schedule is not even loaded', async () => {
    const { service, schedules } = setup();

    await expect(service.assertBookable(request(['t1', 't3']), NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(schedules.getSchedule).not.toHaveBeenCalled();
  });

  it('a problem with the time is a 400 with the reason from bookingTimeProblem', async () => {
    const { service } = setup();
    const inThePast = request(['t1'], '2029-11-30T12:00', '2029-11-30T14:00');
    const offTheGrid = request(['t1'], '2030-01-07T12:15', '2030-01-07T14:00');

    await expect(service.assertBookable(inThePast, NOW)).rejects.toThrow(
      'Booking must start in the future',
    );
    await expect(service.assertBookable(offTheGrid, NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('the 30-minute grid is checked in the time zone of the CLUB, not in UTC', async () => {
    // 10:00-11:00 UTC is 15:45-16:45 in Kathmandu: not on the grid there, although it is in UTC.
    const kathmandu = { ...MONDAY_10_22, timezone: 'Asia/Kathmandu' };
    const { service } = setup(kathmandu);
    const utc = { tableIds: ['t1'], startsAt: new Date('2030-01-07T10:00:00Z') };

    await expect(
      service.assertBookable({ ...utc, endsAt: new Date('2030-01-07T11:00:00Z') }, NOW),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('a booking outside the working hours, or on a day without hours: 400', async () => {
    const { service } = setup();
    const afterClosing = request(['t1'], '2030-01-07T21:30', '2030-01-07T22:30');
    const tuesday = request(['t1'], '2030-01-08T12:00', '2030-01-08T13:00');

    await expect(service.assertBookable(afterClosing, NOW)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.assertBookable(tuesday, NOW)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('tables are checked first: a missing table beats a bad time (404, not 400)', async () => {
    const { service } = setup();
    const badTime = request(['ghost'], '2029-11-30T12:00', '2029-11-30T14:00');

    await expect(service.assertBookable(badTime, NOW)).rejects.toBeInstanceOf(NotFoundException);
  });
});

// A tiny imitation of a database transaction: rows saved inside are "pending" and become
// "committed" only when the callback finishes; if it throws, they vanish (ROLLBACK).
// The manager understands manager.create / manager.save / manager.getRepository(...).create|save,
// with or without the entity class as the first argument.
type Row = { id?: string; userId: string; tableId?: string; [key: string]: unknown };
type Save = (...args: unknown[]) => Promise<unknown>;
type FakeManager = {
  create: (target: unknown, data: object) => object;
  save: Save;
  getRepository: (target: unknown) => { create: (data: object) => object; save: Save };
  insert: (target: unknown, data: object) => Promise<unknown>;
};

class FakeDataSource {
  committed: Row[] = [];
  outbox: object[] = []; // outbox rows (lesson 23), committed together with the orders
  transactions = 0;
  nextId = 0;
  conflictingTables = new Set<string>(); // saving one of these fails, like the exclusion constraint

  transaction = async <T>(work: (manager: FakeManager) => Promise<T>): Promise<T> => {
    this.transactions += 1;
    const pending: Row[] = [];
    const save: Save = (...args) => {
      const row = args[args.length - 1] as Row;
      if (row.tableId && this.conflictingTables.has(row.tableId)) {
        return Promise.reject(new Error('conflicting key value violates exclusion constraint'));
      }
      row.id ??= `row-${(this.nextId += 1)}`;
      pending.push(row);
      return Promise.resolve(row);
    };
    const pendingOutbox: object[] = [];
    const create = (_target: unknown, data: object) => ({ ...data });
    const manager: FakeManager = {
      create,
      save,
      getRepository: () => ({ create: (data) => data, save }),
      insert: (_target, data) => Promise.resolve(pendingOutbox.push(data)),
    };
    const result = await work(manager);
    this.committed.push(...pending); // only reached when `work` did not throw
    this.outbox.push(...pendingOutbox);
    return result;
  };
}

describe('OrdersService.saveAll (your part)', () => {
  const when = { startsAt: kyiv('2030-01-07T12:00'), endsAt: kyiv('2030-01-07T14:00') };
  const FREE = { priceCents: 0, currency: 'usd', expiresAt: kyiv('2030-01-01T00:15') };

  function setupSave() {
    const db = new FakeDataSource();
    // Using the plain repository means working OUTSIDE the transaction: the test forbids it.
    const outsideTheTransaction = () => {
      throw new Error('the plain repository was used: that is outside the transaction');
    };
    const service = new OrdersService(
      {
        create: outsideTheTransaction,
        save: outsideTheTransaction,
      } as unknown as Repository<Order>,
      db as unknown as DataSource,
      {} as BilliardTablesService,
      {} as RoomsService,
      {} as ClubScheduleService,
      {} as AuditService,
      {} as Repository<Payment>,
      {} as PaymentGateway,
      {} as ConfigService,
      {} as MembershipsService,
    );
    return { service, db };
  }

  it('books every table in ONE transaction and returns one order per table', async () => {
    const { service, db } = setupSave();

    const created = await service.saveAll('u1', { tableIds: ['t1', 't2'], ...when }, FREE);

    expect(db.transactions).toBe(1);
    expect(created).toHaveLength(2);
    expect(db.committed).toEqual([
      expect.objectContaining({ userId: 'u1', tableId: 't1' }),
      expect.objectContaining({ userId: 'u1', tableId: 't2' }),
    ]);
  });

  it('takes the tables in sorted order, whatever the order of the request (no deadlocks)', async () => {
    const { service, db } = setupSave();

    await service.saveAll('u1', { tableIds: ['t3', 't1', 't2'], ...when }, FREE);

    expect(db.committed.map((row) => row.tableId)).toEqual(['t1', 't2', 't3']);
  });

  it('does not reorder the array of the caller', async () => {
    const { service } = setupSave();
    const tableIds = ['t3', 't1', 't2'];

    await service.saveAll('u1', { tableIds, ...when }, FREE);

    expect(tableIds).toEqual(['t3', 't1', 't2']);
  });

  it('all or nothing: when one table conflicts nothing is committed and the error reaches the caller', async () => {
    const { service, db } = setupSave();
    db.conflictingTables.add('t2');

    await expect(
      service.saveAll('u1', { tableIds: ['t1', 't2', 't3'], ...when }, FREE),
    ).rejects.toThrow('exclusion constraint');

    expect(db.committed).toEqual([]); // t1 was saved before t2 failed, and it was rolled back
  });

  // ---- lesson 19: a booking that has to be paid ----
  const PAID = { priceCents: 2000, currency: 'usd', expiresAt: kyiv('2029-12-01T10:15') };
  const isPayment = (row: Row) => 'amountCents' in row;

  it('a paid booking: ONE pending payment for all tables, saved BEFORE the orders', async () => {
    const { service, db } = setupSave();

    await service.saveAll('u1', { tableIds: ['t1', 't2'], ...when }, PAID);

    expect(db.transactions).toBe(1);
    expect(db.committed.filter(isPayment)).toHaveLength(1);
    expect(isPayment(db.committed[0])).toBe(true); // the orders point at it, so it comes first
    const payment = db.committed[0];
    expect(payment).toMatchObject({
      userId: 'u1',
      amountCents: 4000, // 2000 per table, two tables
      currency: 'usd',
      expiresAt: PAID.expiresAt,
      status: PaymentStatus.PENDING,
    });
  });

  it('a paid booking: every order is pending, points at the payment and keeps its own price', async () => {
    const { service, db } = setupSave();

    const created = await service.saveAll('u1', { tableIds: ['t2', 't1'], ...when }, PAID);

    const payment = db.committed.find(isPayment)!;
    const orders = db.committed.filter((row) => !isPayment(row));
    expect(orders.map((order) => order.tableId)).toEqual(['t1', 't2']);
    for (const order of orders) {
      expect(order).toMatchObject({
        userId: 'u1',
        status: OrderStatus.PENDING,
        paymentId: payment.id,
        priceCents: 2000,
      });
    }
    expect(created).toHaveLength(2); // the caller gets the orders, not the payment
    expect(created.every((order) => order.paymentId === payment.id)).toBe(true);
  });

  it('a free booking: no payment at all, the orders are not pending', async () => {
    const { service, db } = setupSave();

    await service.saveAll('u1', { tableIds: ['t1'], ...when }, FREE);

    expect(db.committed.filter(isPayment)).toEqual([]);
    expect(db.committed[0].status).not.toBe(OrderStatus.PENDING);
    expect(db.committed[0].paymentId ?? null).toBeNull();
  });

  it('all or nothing for money too: when a table conflicts, the payment is rolled back with the orders', async () => {
    const { service, db } = setupSave();
    db.conflictingTables.add('t2');

    await expect(service.saveAll('u1', { tableIds: ['t1', 't2'], ...when }, PAID)).rejects.toThrow(
      'exclusion constraint',
    );

    expect(db.committed).toEqual([]);
  });
});

// ---- Stage 5: cancelling and listing ----------------------------------------------------------------

const USER1 = { id: 'u1', role: UserRole.USER };
const ADMIN = { id: 'a1', role: UserRole.ADMIN };
const BOSS = { id: 's1', role: UserRole.SUPERADMIN };

// o1 and o5 belong to u1: o1 starts in the future, o5 has already started. o2 belongs to u2.
const ORDERS: Partial<Order>[] = [
  { id: 'o1', userId: 'u1', status: OrderStatus.RESERVED, startsAt: kyiv('2030-01-07T12:00') },
  { id: 'o2', userId: 'u2', status: OrderStatus.RESERVED, startsAt: kyiv('2030-01-07T12:00') },
  { id: 'o3', userId: 'u1', status: OrderStatus.CANCELLED, startsAt: kyiv('2030-01-07T12:00') },
  { id: 'o4', userId: 'u1', status: OrderStatus.FINISHED, startsAt: kyiv('2029-11-01T12:00') },
  { id: 'o5', userId: 'u1', status: OrderStatus.RESERVED, startsAt: kyiv('2029-11-30T12:00') },
];

function setupOrders(findAndCount = jest.fn()) {
  const rows = ORDERS.map((order) => ({ ...order }) as Order);
  const repo = {
    findOneBy: jest.fn(({ id }: { id: string }) =>
      Promise.resolve(rows.find((row) => row.id === id) ?? null),
    ),
    save: jest.fn((order: Order) => {
      Object.assign(rows.find((row) => row.id === order.id) ?? {}, order);
      return Promise.resolve(order);
    }),
    // A conditional UPDATE like the database does it: only rows matching EVERY field of `where`.
    update: jest.fn((where: Partial<Order>, set: Partial<Order>) => {
      const matched = rows.filter((row) =>
        Object.entries(where).every(([key, value]) => row[key as keyof Order] === value),
      );
      matched.forEach((row) => Object.assign(row, set));
      return Promise.resolve({ affected: matched.length });
    }),
    findAndCount,
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  // A transaction whose manager updates the same rows and remembers the outbox rows (lesson 23).
  const outbox: object[] = [];
  const dataSource = {
    transaction: <T>(work: (manager: unknown) => Promise<T>) =>
      work({
        update: (_target: unknown, where: Partial<Order>, set: Partial<Order>) =>
          repo.update(where, set),
        insert: (_target: unknown, data: object) => Promise.resolve(outbox.push(data)),
      }),
  };
  const service = new OrdersService(
    repo as unknown as Repository<Order>,
    dataSource as unknown as DataSource,
    {} as BilliardTablesService,
    {} as RoomsService,
    {} as ClubScheduleService,
    audit as unknown as AuditService,
    {} as Repository<Payment>,
    {} as PaymentGateway,
    {} as ConfigService,
    {} as MembershipsService,
  );
  return { service, repo, audit, rows, outbox };
}

describe('OrdersService.cancel (your part)', () => {
  it('the owner cancels a reserved booking that has not started: it becomes cancelled, no audit entry', async () => {
    const { service, audit, rows } = setupOrders();

    const cancelled = await service.cancel(USER1, 'o1', NOW);

    expect(cancelled.status).toBe(OrderStatus.CANCELLED);
    expect(rows.find((row) => row.id === 'o1')?.status).toBe(OrderStatus.CANCELLED);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('a booking of somebody else looks exactly like a missing one: 404, nothing saved', async () => {
    const { service, rows } = setupOrders();

    await expect(service.cancel(USER1, 'o2', NOW)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.cancel(USER1, 'ghost', NOW)).rejects.toBeInstanceOf(NotFoundException);
    expect(rows.map((row) => row.status)).toEqual(ORDERS.map((order) => order.status));
  });

  it('only a reserved booking can be cancelled: cancelled and finished ones give 409', async () => {
    const { service, rows } = setupOrders();

    await expect(service.cancel(USER1, 'o3', NOW)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.cancel(USER1, 'o4', NOW)).rejects.toBeInstanceOf(ConflictException);
    expect(rows.map((row) => row.status)).toEqual(ORDERS.map((order) => order.status));
  });

  it('a regular user cannot cancel a booking that has already started (409)', async () => {
    const { service, rows } = setupOrders();

    await expect(service.cancel(USER1, 'o5', NOW)).rejects.toBeInstanceOf(ConflictException);
    expect(rows.map((row) => row.status)).toEqual(ORDERS.map((order) => order.status));
  });

  it('an admin cancels a booking of another user and the action is written to the audit journal', async () => {
    const { service, audit } = setupOrders();

    const cancelled = await service.cancel(ADMIN, 'o2', NOW);

    expect(cancelled.status).toBe(OrderStatus.CANCELLED);
    expect(audit.record).toHaveBeenCalledWith('a1', AuditAction.OrderCancel, 'o2', {
      userId: 'u2',
    });
  });

  it('an admin and a superadmin may also cancel a booking that has already started', async () => {
    // Fresh data for each check: after the first cancellation the booking is no longer reserved.
    await expect(setupOrders().service.cancel(ADMIN, 'o5', NOW)).resolves.toMatchObject({
      status: OrderStatus.CANCELLED,
    });
    await expect(setupOrders().service.cancel(BOSS, 'o5', NOW)).resolves.toMatchObject({
      status: OrderStatus.CANCELLED,
    });
  });

  it('the state rule holds for admins too: a cancelled booking cannot be cancelled again (409)', async () => {
    const { service, audit } = setupOrders();

    await expect(service.cancel(ADMIN, 'o3', NOW)).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('OrdersService.findAll (your part)', () => {
  it('asks the database for ONE page: skip = (page - 1) * limit, newest bookings first', async () => {
    const findAndCount = jest.fn().mockResolvedValue([[], 25]);
    const { service } = setupOrders(findAndCount);

    await service.findAll({ page: 3, limit: 10 });

    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ order: { startsAt: 'DESC' }, skip: 20, take: 10 }),
    );
  });

  it('passes the filters to the query', async () => {
    const findAndCount = jest.fn().mockResolvedValue([[], 0]);
    const { service } = setupOrders(findAndCount);

    await service.findAll({
      page: 1,
      limit: 20,
      status: OrderStatus.RESERVED,
      tableId: 't1',
      userId: 'u1',
    });

    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: OrderStatus.RESERVED, tableId: 't1', userId: 'u1' },
      }),
    );
  });

  it('returns the items of the page with the paging meta (25 bookings, 10 per page = 3 pages)', async () => {
    const page = [{ id: 'o1' }, { id: 'o2' }] as Order[];
    const { service } = setupOrders(jest.fn().mockResolvedValue([page, 25]));

    const result = await service.findAll({ page: 3, limit: 10 });

    expect(result.items).toBe(page); // the last page holds fewer items than the limit
    expect(result.meta).toEqual({ page: 3, limit: 10, total: 25, totalPages: 3 });
  });

  it('a page beyond the end is empty, but the meta still tells the truth', async () => {
    const { service } = setupOrders(jest.fn().mockResolvedValue([[], 25]));

    const result = await service.findAll({ page: 4, limit: 10 });

    expect(result.items).toEqual([]);
    expect(result.meta).toMatchObject({ page: 4, total: 25, totalPages: 3 });
  });
});

describe('OrdersService.findMine', () => {
  it('always filters by the user from the token', async () => {
    const findAndCount = jest.fn().mockResolvedValue([[], 0]);
    const { service } = setupOrders(findAndCount);

    await service.findMine('u1', { page: 1, limit: 20, status: OrderStatus.RESERVED });

    expect(findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: OrderStatus.RESERVED, userId: 'u1' } }),
    );
  });
});

// ---- Lesson 18: finishing the past orders ------------------------------------------------------------

describe('OrdersService.finishPastOrders (your part)', () => {
  function setupFinish(affected: number | undefined) {
    const update = jest.fn().mockResolvedValue({ affected });
    const service = new OrdersService(
      { update } as unknown as Repository<Order>,
      {} as DataSource,
      {} as BilliardTablesService,
      {} as RoomsService,
      {} as ClubScheduleService,
      {} as AuditService,
      {} as Repository<Payment>,
      {} as PaymentGateway,
      {} as ConfigService,
      {} as MembershipsService,
    );
    return { service, update };
  }

  it('turns the reserved orders that are over into finished with ONE conditional update', async () => {
    const { service, update } = setupFinish(2);

    await service.finishPastOrders(NOW);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      { status: OrderStatus.RESERVED, endsAt: LessThanOrEqual(NOW) },
      { status: OrderStatus.FINISHED },
    );
  });

  it('returns how many orders were finished', async () => {
    const { service } = setupFinish(3);

    await expect(service.finishPastOrders(NOW)).resolves.toBe(3);
  });

  it('returns 0 when the driver does not report a count', async () => {
    const { service } = setupFinish(undefined);

    await expect(service.finishPastOrders(NOW)).resolves.toBe(0);
  });
});
