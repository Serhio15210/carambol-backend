import {
  GOOGLE_TOKEN_VERIFIER,
  GoogleTokenVerifier,
} from '@/modules/auth/google/google-token-verifier';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { configureApp } from '@/app.setup';
import { useRedisIoAdapter } from '@/database/redis-io.adapter';
import { REDIS } from '@/database/redis.module';
import { ensureSuperadmin } from '@/database/seeds/superadmin.seed';
import { PAYMENT_GATEWAY, PaymentGateway } from '@/modules/payments/payment-gateway';
import { STORAGE_GATEWAY, StorageGateway } from '@/modules/storage/storage-gateway';
import {
  NOTIFICATION_SENDER,
  NotificationSender,
} from '@/modules/notifications/notification-sender';
import { User } from '@/modules/users/entities/user.entity';

// The real app: the same modules as production and the same setup as main.ts (configureApp).
// Pass a payment gateway to replace Stripe (the tests never call the real one), and a notification
// sender to record the messages instead of sending them.
export async function createTestApp(
  options: {
    paymentGateway?: PaymentGateway;
    notificationSender?: NotificationSender;
    googleVerifier?: GoogleTokenVerifier;
    storageGateway?: StorageGateway;
  } = {},
): Promise<INestApplication> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (options.paymentGateway) {
    builder = builder.overrideProvider(PAYMENT_GATEWAY).useValue(options.paymentGateway);
  }
  if (options.notificationSender) {
    builder = builder.overrideProvider(NOTIFICATION_SENDER).useValue(options.notificationSender);
  }
  if (options.googleVerifier) {
    builder = builder.overrideProvider(GOOGLE_TOKEN_VERIFIER).useValue(options.googleVerifier);
  }
  if (options.storageGateway) {
    builder = builder.overrideProvider(STORAGE_GATEWAY).useValue(options.storageGateway);
  }
  const moduleRef = await builder.compile();
  // rawBody: true, like main.ts: webhook signatures are checked against the original bytes.
  const app = moduleRef.createNestApplication({ rawBody: true });
  configureApp(app);
  await useRedisIoAdapter(app);
  await app.init(); // no listen(): supertest talks to the server in memory
  return app;
}

// Empties every table of our entities, so each test starts from the same state.
// The migrations table is left alone: the schema stays as globalSetup built it.
// Redis is emptied too (the TEST database only, number 1): counters must not leak between tests.
export async function resetDatabase(app: INestApplication): Promise<void> {
  await app.get<Redis>(REDIS).flushdb();
  const dataSource = app.get(DataSource);
  const tables = dataSource.entityMetadatas.map((meta) => `"${meta.tableName}"`).join(', ');
  await dataSource.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}

export const api = (app: INestApplication) => request(app.getHttpServer());

// Registers a regular user through the API and returns its tokens and public data.
export async function registerUser(
  app: INestApplication,
  overrides: Partial<Record<'userName' | 'email' | 'phone' | 'password', string>> = {},
) {
  const res = await api(app)
    .post('/api/v1/auth/register')
    .send({
      userName: 'player1',
      firstName: 'Test',
      lastName: 'Player',
      email: 'player1@example.com',
      phone: '+380671110001',
      password: 'password123',
      ...overrides,
    })
    .expect(201);
  return res.body as { accessToken: string; refreshToken: string; user: { id: string } };
}

// The first superadmin, created the same way the seed does, then logged in through the API.
export async function loginAsSuperadmin(app: INestApplication): Promise<string> {
  const settings = {
    userName: 'boss',
    email: 'boss@example.com',
    phone: '+380671110099',
    password: 'boss-pass-123',
  };
  await ensureSuperadmin(app.get(DataSource).getRepository(User), settings);
  const res = await api(app)
    .post('/api/v1/auth/login')
    .send({ login: settings.email, password: settings.password })
    .expect(200);
  return (res.body as { accessToken: string }).accessToken;
}
