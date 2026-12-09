import { Inject, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { REDIS } from '@/database/redis.module';

// The cached schedule of one club (lesson 22): JSON of ClubSchedule under club-schedule:<clubId>.
// Every write of the schedule must delete this key; the lifetime is only a safety net for a forgotten one.
export const SCHEDULE_CACHE_TTL_SECONDS = 60 * 60;

export const scheduleCacheKey = (clubId: string): string => `club-schedule:${clubId}`;

// A separate small service, so that both ClubScheduleService and ClubsService can drop the cached
// schedule (ClubsService cannot call ClubScheduleService: that one already depends on ClubsService).
@Injectable()
export class ScheduleCache {
  private readonly logger = new Logger(ScheduleCache.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // Called AFTER every saved change of the schedule: the 4 writes of ClubScheduleService and
  // ClubsService.update (time zone) / remove. Redis down: warn only, the key expires by its lifetime.
  async forget(clubId: string): Promise<void> {
    const key = scheduleCacheKey(clubId);
    try {
      await this.redis.del(key);
    } catch {
      this.logger.warn(`Redis error in forget: failed to delete schedule cache for club ${clubId}`);
    }
  }
}
