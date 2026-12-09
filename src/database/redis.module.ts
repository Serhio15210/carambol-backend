import { Global, Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

// The token to inject the client with: @Inject(REDIS) private readonly redis: Redis.
export const REDIS = Symbol('REDIS');

// One Redis connection for the whole app. @Global: any module may inject REDIS without importing
// this module, the same way every module reaches PostgreSQL through TypeORM.
@Global()
@Module({
  providers: [
    {
      provide: REDIS,
      inject: [ConfigService],
      useFactory: async (config: ConfigService): Promise<Redis> => {
        const client = new Redis(config.getOrThrow<string>('redis.url'), {
          // We connect ourselves below, so the app does not start until Redis answers
          // (the same as PostgreSQL: a missing Redis at start is a deployment error).
          lazyConnect: true,
          // Later, if Redis goes down, a command fails AT ONCE instead of waiting in a queue
          // until Redis comes back: a hanging login is worse than a clear error.
          enableOfflineQueue: false,
          maxRetriesPerRequest: 1,
        });
        await client.connect();
        return client;
      },
    },
  ],
  exports: [REDIS],
})
export class RedisModule implements OnModuleDestroy {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // app.close() (and the e2e tests) end here: without quit() the open socket keeps Node alive.
  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
