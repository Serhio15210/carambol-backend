import { INestApplication } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { User } from '@/modules/users/entities/user.entity';
import { FakeGoogleVerifier } from './utils/fake-google-verifier';
import { api, createTestApp, registerUser, resetDatabase } from './utils/test-app';

type LoginBody = { accessToken: string; user: { id: string; email: string | null } };

describe('Sign in with Google (e2e)', () => {
  let app: INestApplication;
  let google: FakeGoogleVerifier;
  let users: Repository<User>;

  const signIn = (idToken: string) => api(app).post('/api/v1/auth/google').send({ idToken });
  // registerUser() creates player1@example.com; here its email is confirmed or not.
  const existing = async (emailConfirmed: boolean) => {
    const { user } = await registerUser(app);
    await users.update({ id: user.id }, { emailVerifiedAt: emailConfirmed ? new Date() : null });
    return user;
  };
  const googleOf = (id: string) => users.findOneByOrFail({ id }).then((user) => user.googleId);

  beforeAll(async () => {
    google = new FakeGoogleVerifier();
    app = await createTestApp({ googleVerifier: google });
    users = app.get(DataSource).getRepository(User);
  });

  beforeEach(async () => {
    google.reset();
    await resetDatabase(app);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('ready', () => {
    it('a token Google does not accept: 401; not a JWT at all: 400', async () => {
      await signIn('eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.c2ln').expect(401);
      await signIn('not-a-jwt').expect(400);
    });
  });

  describe('step 5a: find or link the account (your part)', () => {
    it('an account already linked to this Google sub logs in (even if the Google email changed)', async () => {
      const user = await existing(true);
      await users.update({ id: user.id }, { googleId: 'sub-1' });

      const res = await signIn(
        google.issue({ sub: 'sub-1', email: 'new-address@gmail.com', emailVerified: true }),
      ).expect(200);

      expect((res.body as LoginBody).user.id).toBe(user.id);
      await api(app)
        .get('/api/v1/users/me')
        .set('Authorization', `Bearer ${(res.body as LoginBody).accessToken}`)
        .expect(200);
    });

    it('same email, confirmed on both sides: links the Google account and logs in', async () => {
      const user = await existing(true);

      const res = await signIn(
        google.issue({ sub: 'sub-2', email: 'player1@example.com', emailVerified: true }),
      ).expect(200);

      expect((res.body as LoginBody).user.id).toBe(user.id);
      await expect(googleOf(user.id)).resolves.toBe('sub-2');
    });

    it('same email but NOT confirmed here: 409 and nothing is linked (pre-hijacking)', async () => {
      const user = await existing(false);

      await signIn(
        google.issue({ sub: 'sub-3', email: 'player1@example.com', emailVerified: true }),
      ).expect(409);

      await expect(googleOf(user.id)).resolves.toBeNull();
    });

    it('a Google email that Google does not vouch for is never used to link', async () => {
      const user = await existing(true);

      await signIn(
        google.issue({ sub: 'sub-4', email: 'player1@example.com', emailVerified: false }),
      );

      await expect(googleOf(user.id)).resolves.toBeNull();
    });
  });

  describe('step 5b: a new account from Google (your part)', () => {
    it('a new person: 200, an account with the Google email (confirmed), no phone, linked', async () => {
      const res = await signIn(
        google.issue({
          sub: 'sub-5',
          email: 'anna@gmail.com',
          emailVerified: true,
          givenName: 'Anna',
          familyName: 'K',
        }),
      ).expect(200);

      const created = await users.findOneByOrFail({ id: (res.body as LoginBody).user.id });
      expect(created).toMatchObject({
        email: 'anna@gmail.com',
        phone: null,
        googleId: 'sub-5',
        firstName: 'Anna',
        lastName: 'K',
      });
      expect(created.emailVerifiedAt).not.toBeNull();
      expect(created.userName).toEqual(expect.any(String));
    });

    it('signing in again opens the SAME account', async () => {
      const first = await signIn(
        google.issue({ sub: 'sub-6', email: 'anna@gmail.com', emailVerified: true }),
      ).expect(200);
      const second = await signIn(
        google.issue({ sub: 'sub-6', email: 'anna@gmail.com', emailVerified: true }),
      ).expect(200);

      expect((second.body as LoginBody).user.id).toBe((first.body as LoginBody).user.id);
      await expect(users.count()).resolves.toBe(1);
    });

    it('an email Google does not vouch for is not stored: the account has no email', async () => {
      const res = await signIn(
        google.issue({ sub: 'sub-7', email: 'someone@company.example', emailVerified: false }),
      ).expect(200);

      const created = await users.findOneByOrFail({ id: (res.body as LoginBody).user.id });
      expect(created.email).toBeNull();
      expect(created.emailVerifiedAt).toBeNull();
    });

    it('no names from Google still makes a valid account', async () => {
      await signIn(
        google.issue({ sub: 'sub-8', email: null, givenName: null, familyName: null }),
      ).expect(200);
    });

    it('two different Google people get different userNames', async () => {
      await signIn(google.issue({ sub: 'sub-9' })).expect(200);
      await signIn(google.issue({ sub: 'sub-10' })).expect(200);

      const names = (await users.find()).map((user) => user.userName);
      expect(new Set(names).size).toBe(2);
    });

    it('a Google account without a phone: asking for an SMS code is a clear 400', async () => {
      const res = await signIn(google.issue({ sub: 'sub-11' })).expect(200);

      await api(app)
        .post('/api/v1/auth/verify-phone/send')
        .set('Authorization', `Bearer ${(res.body as LoginBody).accessToken}`)
        .expect(400);
    });
  });
});
