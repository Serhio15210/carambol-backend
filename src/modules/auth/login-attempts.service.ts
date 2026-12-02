import { Inject, Injectable, Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';
import { REDIS } from '@/database/redis.module';

// Fixed window: the first failure opens a 15-minute window, the 5th failure inside it locks
// this login FROM THIS IP until the window ends (the key expires by itself).
// shortcut: constants in code; move them to config when someone needs to tune them per environment.
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_SECONDS = 15 * 60;

// login + IP (decided in lesson 22): a bot on one IP is stopped, while the real owner on another
// IP can still log in. shortcut: a botnet with many IPs is not stopped by this; that needs a
// per-login limit too, or a CAPTCHA / edge rate limiting (lesson 33).
export const loginFailKey = (login: string, ip: string): string => `login-fail:${login}:${ip}`;

@Injectable()
// FAIL OPEN (decided in lesson 22): when Redis does not answer, the login goes on without the limit
// (bcrypt still slows a bot down) and a warning is logged. Only Redis errors are caught: the 429 is
// thrown outside the try, so it always reaches the client.
export class LoginAttemptsService {
  private readonly logger = new Logger(LoginAttemptsService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  // 429 when this login from this IP already has LOGIN_MAX_FAILURES failures; Retry-After = the
  // seconds the key still lives. Redis returns strings: GET gives '5', or null when there is no key.
  async assertNotLocked(login: string, ip: string): Promise<void> {
    let attempt = null;
    let ttl = null;
    try {
      const key = loginFailKey(login, ip);
      attempt = await this.redis.get(key);
      ttl = await this.redis.ttl(key);
    } catch (err) {
      this.logger.warn(`Redis error in assertNotLocked: ${String(err)}`);
    }
    if (attempt && ttl && Number(attempt) >= LOGIN_MAX_FAILURES) {
      throw new TooManyRequestsException(
        `Too many failed login attempts. Please try again after ${ttl} seconds.`,
        ttl,
      );
    }
  }

  // INCR is atomic (copies of the app never lose a failure); NX sets the lifetime on the FIRST failure
  // only, so later failures do not move the end of the window.
  async recordFailure(login: string, ip: string): Promise<void> {
    try {
      const key = loginFailKey(login, ip);

      await this.redis.incr(key);
      await this.redis.expire(key, LOGIN_WINDOW_SECONDS, 'NX');
    } catch (err) {
      this.logger.warn(`Redis error in recordFailure: ${String(err)}`);
    }
  }

  // A successful login forgets the failures.
  async reset(login: string, ip: string): Promise<void> {
    try {
      const key = loginFailKey(login, ip);
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(`Redis error in reset: ${String(err)}`);
    }
  }
}
