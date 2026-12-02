import { Inject, Injectable } from '@nestjs/common';
import { Redis } from 'ioredis';
import { DataSource } from 'typeorm';
import { REDIS } from '@/database/redis.module';

export type HealthStatus = {
  status: 'ok';
  database: 'up' | 'down';
  redis: 'up' | 'down';
  timestamp: string;
};

// @Injectable() говорит Nest: «этот класс можно создавать и внедрять в другие классы».
// Сам класс ничего не знает о HTTP: только логика проверки.
@Injectable()
export class HealthService {
  // DataSource — подключение к БД от TypeORM. Мы его не создаём,
  // Nest передаёт его в конструктор сам (Dependency Injection).
  constructor(
    private readonly dataSource: DataSource,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async check(): Promise<HealthStatus> {
    return {
      status: 'ok',
      database: await this.checkDatabase(),
      redis: await this.checkRedis(),
      timestamp: new Date().toISOString(),
    };
  }

  private async checkDatabase(): Promise<'up' | 'down'> {
    try {
      await this.dataSource.query('SELECT 1');
      return 'up';
    } catch {
      return 'down';
    }
  }

  // TODO(human), lesson 22 step 1: 'up' when Redis answers, 'down' when it does not.
  // Redis has a command made for exactly this (its answer is the string 'PONG'); the client calls
  // every Redis command as a method of the same name. Like checkDatabase: never throw from here.
  private async checkRedis(): Promise<'up' | 'down'> {
    const status = await this.redis.ping().catch(() => 'down');
    if (status === 'PONG') {
      return 'up';
    }
    return 'down';
  }
}
