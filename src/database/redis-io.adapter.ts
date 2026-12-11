import { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import { REDIS } from './redis.module';

// Socket.IO rooms live in the memory of ONE copy of the app. With this adapter every emit is also
// published to Redis (Pub/Sub), and the other copies deliver it to their own sockets in that room.
export class RedisIoAdapter extends IoAdapter {
  private pub?: Redis;
  private sub?: Redis;

  constructor(private readonly app: INestApplicationContext) {
    super(app);
  }

  // Two NEW connections: a subscribed connection cannot run ordinary commands, and the shared REDIS
  // client must stay free for the cache and the rate limiter.
  async connect(): Promise<void> {
    const shared = this.app.get<Redis>(REDIS);
    this.pub = shared.duplicate();
    this.sub = shared.duplicate();
    await Promise.all([this.pub.connect(), this.sub.connect()]);
  }

  createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, options) as Server;
    if (!this.pub || !this.sub) {
      throw new Error('RedisIoAdapter.connect() must run before the app starts listening');
    }
    // Pub/Sub channels ignore the database number: tests (db 1) and dev (db 0) on one Redis would
    // hear each other. The db number in the channel name keeps them apart.
    const key = `socket.io:db${this.pub.options.db ?? 0}`;
    server.adapter(createAdapter(this.pub, this.sub, { key }));
    return server;
  }

  // Nest calls close() once per socket server, then dispose() once: the connections end here.
  async dispose(): Promise<void> {
    await super.dispose();
    await Promise.all([this.pub?.quit(), this.sub?.quit()]);
  }
}

// main.ts and the e2e tests: the same adapter, connected before app.init()/listen().
export async function useRedisIoAdapter(
  app: INestApplicationContext & {
    useWebSocketAdapter(adapter: RedisIoAdapter): unknown;
  },
): Promise<void> {
  const adapter = new RedisIoAdapter(app);
  await adapter.connect();
  app.useWebSocketAdapter(adapter);
}
