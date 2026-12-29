import { INestApplication, NotFoundException } from '@nestjs/common';
import { compare } from 'bcryptjs';
import { DataSource } from 'typeorm';
import { Actor, UsersService } from '@/modules/users/users.service';
import {
  api,
  createTestApp,
  loginAsSuperadmin,
  registerUser,
  resetDatabase,
} from './utils/test-app';

// Lesson 27: a deleted user keeps the row (orders, payments and the audit log point at it) but loses
// everything that says WHO it was.
describe('Erasing a user (e2e)', () => {
  let app: INestApplication;

  type RawUser = {
    userName: string;
    firstName: string;
    lastName: string;
    email: string | null;
    phone: string | null;
    googleId: string | null;
    emailVerifiedAt: Date | null;
    phoneVerifiedAt: Date | null;
    passwordHash: string;
    deletedAt: Date | null;
  };
  // Straight from the table: the app itself no longer sees a deleted user.
  const rawUser = async (id: string): Promise<RawUser | undefined> => {
    const rows: RawUser[] = await app
      .get(DataSource)
      .query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0];
  };

  // A request, not yet sent: the test adds .expect(...) to it.
  const deleteAsAdmin = (id: string, adminToken: string) =>
    api(app).delete(`/api/v1/admin/users/${id}`).set('Authorization', `Bearer ${adminToken}`);

  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(async () => {
    await resetDatabase(app);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('step 5a: the admin deletes a user (your part)', () => {
    it('the row stays, but nothing in it points at the person', async () => {
      const admin = await loginAsSuperadmin(app);
      const { user } = await registerUser(app);
      await app
        .get(DataSource)
        .query(
          `UPDATE users SET "googleId" = 'google-sub-1', "emailVerifiedAt" = now(), "phoneVerifiedAt" = now() WHERE id = $1`,
          [user.id],
        );

      await deleteAsAdmin(user.id, admin).expect(204);

      const row = await rawUser(user.id);
      expect(row).toBeDefined(); // kept: orders and payments still point at this id
      expect(row?.deletedAt).not.toBeNull();
      expect(row?.email).toBeNull();
      expect(row?.phone).toBeNull();
      expect(row?.googleId).toBeNull();
      expect(row?.emailVerifiedAt).toBeNull();
      expect(row?.phoneVerifiedAt).toBeNull();
      expect(row?.userName).toBe(`deleted-${user.id}`);
      expect(row?.firstName).not.toBe('Test');
      expect(row?.lastName).not.toBe('Player');
    });

    it('the old password hash is gone: it no longer matches the old password', async () => {
      const admin = await loginAsSuperadmin(app);
      const { user } = await registerUser(app);

      await deleteAsAdmin(user.id, admin).expect(204);

      const row = await rawUser(user.id);
      expect(await compare('password123', row?.passwordHash ?? '')).toBe(false);
    });

    it('the same userName, email and phone can be registered again', async () => {
      const admin = await loginAsSuperadmin(app);
      const { user } = await registerUser(app);
      await deleteAsAdmin(user.id, admin).expect(204);

      const again = await registerUser(app); // the same data, expects 201

      expect(again.user.id).not.toBe(user.id);
    });

    it('deleting twice: 404, and the erased row is not touched again', async () => {
      const admin = await loginAsSuperadmin(app);
      const { user } = await registerUser(app);
      await deleteAsAdmin(user.id, admin).expect(204);
      const before = await rawUser(user.id);

      await deleteAsAdmin(user.id, admin).expect(404);

      expect(await rawUser(user.id)).toEqual(before);
    });

    it('two admins delete the same user at once: one succeeds, one 404, one audit record', async () => {
      await loginAsSuperadmin(app);
      const { user } = await registerUser(app);
      const [boss] = await app
        .get(DataSource)
        .query<Actor[]>(`SELECT id, role FROM users WHERE "userName" = 'boss'`);
      const users = app.get(UsersService);

      // A barrier: each call reads the user, then waits until the other one has read it too. So both
      // see a living user before either writes, every run. Only the condition in the UPDATE itself can
      // tell the second one that the row is already erased.
      const findById = users.findById.bind(users);
      let arrived = 0;
      let release!: () => void;
      const bothRead = new Promise<void>((resolve) => (release = resolve));
      jest.spyOn(users, 'findById').mockImplementation(async (id: string) => {
        const found = await findById(id);
        if (++arrived === 2) release();
        await bothRead;
        return found;
      });

      const results = await Promise.allSettled([
        users.softDelete(boss, user.id),
        users.softDelete(boss, user.id),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const failed = results.find((r) => r.status === 'rejected');
      expect(failed?.reason).toBeInstanceOf(NotFoundException);
      const [{ n }] = await app
        .get(DataSource)
        .query<
          { n: string }[]
        >(`SELECT count(*) AS n FROM audit_logs WHERE action = 'user.delete' AND "targetId" = $1`, [user.id]);
      expect(Number(n)).toBe(1);
    });

    it('the old tokens of an erased user stop working', async () => {
      const admin = await loginAsSuperadmin(app);
      const { user, accessToken, refreshToken } = await registerUser(app);
      await deleteAsAdmin(user.id, admin).expect(204);

      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(401);
      await api(app).post('/api/v1/auth/refresh').send({ refreshToken }).expect(401);
    });
  });

  describe('step 5b: a user erases their own account (your part)', () => {
    const deleteMe = (token: string, body: object) =>
      api(app).delete('/api/v1/users/me').set('Authorization', `Bearer ${token}`).send(body);

    it('with the right password: 204, the row is erased and the user is the actor in the audit log', async () => {
      const { user, accessToken } = await registerUser(app);

      await deleteMe(accessToken, { password: 'password123' }).expect(204);

      const row = await rawUser(user.id);
      expect(row?.deletedAt).not.toBeNull();
      expect(row?.email).toBeNull();
      expect(row?.userName).toBe(`deleted-${user.id}`);
      const audit = await app
        .get(DataSource)
        .query<
          { actorId: string }[]
        >(`SELECT "actorId" FROM audit_logs WHERE action = 'user.delete' AND "targetId" = $1`, [user.id]);
      expect(audit).toEqual([{ actorId: user.id }]);
    });

    it('a wrong password: 403 (not 401, the token is fine) and nothing is erased', async () => {
      const { user, accessToken } = await registerUser(app);

      await deleteMe(accessToken, { password: 'not-my-password' }).expect(403);

      const row = await rawUser(user.id);
      expect(row?.deletedAt).toBeNull();
      expect(row?.email).toBe('player1@example.com');
      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);
    });

    it('no password: 400 from the DTO', async () => {
      const { accessToken } = await registerUser(app);

      await deleteMe(accessToken, {}).expect(400);
    });

    it('no token: 401', async () => {
      await api(app).delete('/api/v1/users/me').send({ password: 'password123' }).expect(401);
    });

    it('a superadmin may not erase themselves, even with the right password: 403', async () => {
      const boss = await loginAsSuperadmin(app);

      await deleteMe(boss, { password: 'boss-pass-123' }).expect(403);

      const [row] = await app
        .get(DataSource)
        .query<RawUser[]>(`SELECT * FROM users WHERE "userName" = 'boss'`);
      expect(row.deletedAt).toBeNull();
    });

    it('after erasing, the same token no longer works', async () => {
      const { accessToken } = await registerUser(app);
      await deleteMe(accessToken, { password: 'password123' }).expect(204);

      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(401);
    });
  });
});
