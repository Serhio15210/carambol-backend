import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Socket } from 'socket.io-client';
import { AdminEventsGateway } from '@/modules/notifications/admin-events.gateway';
import { OutboxService } from '@/modules/notifications/outbox.service';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';
import { adminSocket, connectionOutcome, listenOnFreePort } from './utils/socket-client';

describe('Admin events gateway (e2e)', () => {
  let app: INestApplication;
  let baseUrl: string;
  const sockets: Socket[] = [];
  const open = (token?: string) => {
    const socket = adminSocket(baseUrl, token);
    sockets.push(socket);
    return socket;
  };

  beforeAll(async () => {
    app = await createTestApp();
    baseUrl = await listenOnFreePort(app);
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 3: only a valid, not blocked user gets in (your part)', () => {
    it('a valid user connects and can talk to the gateway', async () => {
      // An admin: since step 4 a plain player without clubs is disconnected anyway.
      const socket = open(await loginAsSuperadmin(app));

      await expect(connectionOutcome(socket)).resolves.toBe('connected');
      await expect(socket.emitWithAck('ping')).resolves.toBe('pong');
    });

    it('no token: disconnected', async () => {
      await expect(connectionOutcome(open())).resolves.toBe('disconnected');
    });

    it('a token that is not a JWT: disconnected', async () => {
      await expect(connectionOutcome(open('not-a-jwt'))).resolves.toBe('disconnected');
    });

    it('a token signed with another secret: disconnected', async () => {
      const { user } = await registerUser(app);
      const forged = app.get(JwtService).sign({ sub: user.id }, { secret: 'not-our-secret' });

      await expect(connectionOutcome(open(forged))).resolves.toBe('disconnected');
    });

    it('an expired token: disconnected', async () => {
      const { user } = await registerUser(app);
      const expired = app.get(JwtService).sign({ sub: user.id }, { expiresIn: -10 });

      await expect(connectionOutcome(open(expired))).resolves.toBe('disconnected');
    });

    it('a token revoked by logout: disconnected', async () => {
      const tokens = await registerUser(app);
      await api(app)
        .post('/api/v1/auth/logout')
        .set('Authorization', `Bearer ${tokens.accessToken}`)
        .send({ refreshToken: tokens.refreshToken })
        .expect(204);

      await expect(connectionOutcome(open(tokens.accessToken))).resolves.toBe('disconnected');
    });

    it('a deleted user: disconnected', async () => {
      const admin = await loginAsSuperadmin(app);
      const player = await registerUser(app);
      await api(app)
        .delete(`/api/v1/admin/users/${player.user.id}`)
        .set('Authorization', `Bearer ${admin}`)
        .expect(204);

      await expect(connectionOutcome(open(player.accessToken))).resolves.toBe('disconnected');
    });

    it('a blocked user: disconnected', async () => {
      const admin = await loginAsSuperadmin(app);
      const player = await registerUser(app);
      await api(app)
        .post(`/api/v1/admin/users/${player.user.id}/block`)
        .set('Authorization', `Bearer ${admin}`)
        .expect(200);

      await expect(connectionOutcome(open(player.accessToken))).resolves.toBe('disconnected');
    });
  });

  describe('step 4: rooms decide who gets the events of which club (your part)', () => {
    let admin: string;
    let clubA: string;
    let clubB: string;

    const createClub = async (name: string) =>
      (
        (
          await api(app)
            .post('/api/v1/admin/clubs')
            .set('Authorization', `Bearer ${admin}`)
            .send({ name, address: 'Kyiv', lat: 50.45, lng: 30.52 })
            .expect(201)
        ).body as { id: string }
      ).id;

    const hire = (clubId: string, userId: string, role: 'owner' | 'manager') =>
      api(app)
        .put(`/api/v1/admin/clubs/${clubId}/staff/${userId}`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ role })
        .expect(200);

    // A connected socket and the clubIds of every 'order.reserved' it receives.
    const listen = async (token: string) => {
      const socket = open(token);
      const got: string[] = [];
      socket.on('order.reserved', (payload: { clubId: string }) => got.push(payload.clubId));
      await expect(connectionOutcome(socket)).resolves.toBe('connected');
      return got;
    };

    const notify = async (...clubIds: string[]) => {
      const gateway = app.get(AdminEventsGateway);
      clubIds.forEach((clubId) => gateway.notifyClub(clubId, 'order.reserved', { clubId }));
      await new Promise((resolve) => setTimeout(resolve, 300)); // let the events travel
    };

    beforeEach(async () => {
      admin = await loginAsSuperadmin(app);
      clubA = await createClub('Club A');
      clubB = await createClub('Club B');
    });

    it('an admin gets the events of every club', async () => {
      const got = await listen(admin);

      await notify(clubA, clubB);

      expect(got.sort()).toEqual([clubA, clubB].sort());
    });

    it('a manager of club A gets the events of A only', async () => {
      const manager = await registerUser(app);
      await hire(clubA, manager.user.id, 'manager');
      const got = await listen(manager.accessToken);

      await notify(clubA, clubB);

      expect(got).toEqual([clubA]);
    });

    it('an owner of two clubs gets the events of both', async () => {
      const owner = await registerUser(app);
      await hire(clubA, owner.user.id, 'owner');
      await hire(clubB, owner.user.id, 'owner');
      const got = await listen(owner.accessToken);

      await notify(clubA, clubB);

      expect(got.sort()).toEqual([clubA, clubB].sort());
    });

    it('a plain player without clubs is disconnected', async () => {
      const player = await registerUser(app);

      await expect(connectionOutcome(open(player.accessToken))).resolves.toBe('disconnected');
    });

    it('a superadmin who is also on the staff of A gets an event of A once, not twice', async () => {
      const me = (
        await api(app).get('/api/v1/users/me').set('Authorization', `Bearer ${admin}`).expect(200)
      ).body as { id: string };
      await hire(clubA, me.id, 'owner');
      const got = await listen(admin);

      await notify(clubA);

      expect(got).toEqual([clubA]);
    });
  });

  describe('step 5: a booking reaches the admin panel through the outbox (your part)', () => {
    it('a free booking: the worker delivers the event and the admin socket gets order.reserved', async () => {
      const admin = await loginAsSuperadmin(app);
      const auth = { Authorization: `Bearer ${admin}` };
      const post = async (url: string, body: object) =>
        (await api(app).post(url).set(auth).send(body).expect(201)).body as { id: string };
      const club = await post('/api/v1/admin/clubs', {
        name: 'Live club',
        address: 'Kyiv',
        lat: 50.45,
        lng: 30.52,
        hourlyRateCents: 0,
      });
      // Monday 7 January 2030: the club works 10:00-22:00.
      await api(app)
        .put(`/api/v1/admin/clubs/${club.id}/schedule/hours/1`)
        .set(auth)
        .send({ opensAt: '10:00', closesAt: '22:00' })
        .expect(200);
      const room = await post(`/api/v1/admin/clubs/${club.id}/rooms`, {
        name: 'Main hall',
        widthCm: 3000,
        lengthCm: 3000,
      });
      const table = await post('/api/v1/admin/tables', {
        roomId: room.id,
        number: 1,
        type: 'pool',
        lengthCm: 300,
        widthCm: 150,
        x: 500,
        y: 500,
      });

      const socket = open(admin);
      const got: { clubId: string; orderIds: string[] }[] = [];
      socket.on('order.reserved', (payload: { clubId: string; orderIds: string[] }) =>
        got.push(payload),
      );
      await expect(connectionOutcome(socket)).resolves.toBe('connected');

      const player = await registerUser(app);
      const booked = await api(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${player.accessToken}`)
        .send({
          tableIds: [table.id],
          startsAt: '2030-01-07T12:00:00+02:00',
          endsAt: '2030-01-07T14:00:00+02:00',
        })
        .expect(201);
      const orderIds = (booked.body as { orders: { id: string }[] }).orders.map(
        (order) => order.id,
      );
      expect(got).toEqual([]); // nothing yet: the event waits in the outbox for the worker

      await app.get(OutboxService).deliverDue(); // what the cron tick does every 10 seconds
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(got).toEqual([{ clubId: club.id, orderIds }]);
    });
  });

  describe('step 6: two copies of the app share rooms through Redis', () => {
    let copyB: INestApplication;
    let urlB: string;

    beforeAll(async () => {
      copyB = await createTestApp(); // a second copy: same database, same Redis, its own port
      urlB = await listenOnFreePort(copyB);
    });

    afterAll(async () => {
      await copyB.close();
    });

    it('an admin connected to copy B gets an event emitted on copy A', async () => {
      const admin = await loginAsSuperadmin(app);
      const socket = adminSocket(urlB, admin);
      sockets.push(socket);
      const got: string[] = [];
      socket.on('order.reserved', (payload: { clubId: string }) => got.push(payload.clubId));
      await expect(connectionOutcome(socket)).resolves.toBe('connected');

      app.get(AdminEventsGateway).notifyClub('club-1', 'order.reserved', { clubId: 'club-1' });
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(got).toEqual(['club-1']); // once: copy A does not deliver its own message twice
    });
  });

  describe('lesson 27: only our sites may open a socket (CORS_ORIGINS in tests)', () => {
    it('a page on an allowed site connects', async () => {
      const socket = adminSocket(baseUrl, await loginAsSuperadmin(app), 'http://localhost:5173');
      sockets.push(socket);

      await expect(connectionOutcome(socket)).resolves.toBe('connected');
    });

    it('the Tauri app (tauri://localhost) connects', async () => {
      const socket = adminSocket(baseUrl, await loginAsSuperadmin(app), 'tauri://localhost');
      sockets.push(socket);

      await expect(connectionOutcome(socket)).resolves.toBe('connected');
    });

    it('a page on a foreign site is refused even with a valid token', async () => {
      const socket = adminSocket(baseUrl, await loginAsSuperadmin(app), 'https://evil.example');
      sockets.push(socket);

      await expect(connectionOutcome(socket)).resolves.toBe('disconnected');
    });

    it('a look-alike origin is foreign too', async () => {
      const token = await loginAsSuperadmin(app);
      for (const origin of ['http://localhost:5174', 'http://localhost:5173.evil.example']) {
        const socket = adminSocket(baseUrl, token, origin);
        sockets.push(socket);
        await expect(connectionOutcome(socket)).resolves.toBe('disconnected');
      }
    });

    it('a client without an Origin header (a server, a mobile app) connects', async () => {
      const socket = adminSocket(baseUrl, await loginAsSuperadmin(app));
      sockets.push(socket);

      await expect(connectionOutcome(socket)).resolves.toBe('connected');
    });

    it('long-polling: an allowed site may read the answer, a foreign site is refused', async () => {
      const handshake = (origin: string) =>
        fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, { headers: { Origin: origin } });

      const ours = await handshake('http://localhost:5173');
      const foreign = await handshake('https://evil.example');

      expect(ours.status).toBe(200);
      expect(ours.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
      expect(foreign.status).toBe(403);
    });
  });
});
