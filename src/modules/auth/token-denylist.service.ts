import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { REDIS } from '@/database/redis.module';

// Revoked access tokens (lesson 22): revoked-token:<jti> lives exactly until the token would expire by
// itself (exp), so the list only ever holds tokens that are revoked AND not yet expired.
export const revokedTokenKey = (jti: string): string => `revoked-token:${jti}`;

// logout-all: one key per user holding the moment (ms) before which all their tokens are invalid.
export const revokedBeforeKey = (userId: string): string => `tokens-revoked-before:${userId}`;

// FAIL OPEN (decided in lesson 22): Redis down -> warn, and the token counts as not revoked. While
// Redis is down a stolen and revoked token works until its exp (at most the access token lifetime).
@Injectable()
export class TokenDenylistService {
  private readonly logger = new Logger(TokenDenylistService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService,
  ) {}

  // How long the logout-all mark must live: no token issued before it may outlive it.
  // shortcut: the refresh lifetime (days) is used, which is longer than any access token; derive it from
  // jwt.accessExpiresIn when that setting gets a parser.
  private get revokedBeforeTtlSeconds(): number {
    return this.config.getOrThrow<number>('jwt.refreshExpiresInDays') * 24 * 60 * 60;
  }

  // Remembers the token as revoked until its own expiry.
  // expiresAt is the token's exp: SECONDS since 1970 (JWT counts in seconds, Date.now() in ms).
  // A token that has already expired needs no entry (and Redis refuses EX 0 or less).
  async revoke(jti: string, expiresAt: number): Promise<void> {
    try {
      const ttlSeconds = expiresAt - Math.floor(Date.now() / 1000);
      if (ttlSeconds > 0) {
        await this.redis.set(revokedTokenKey(jti), '1', 'EX', ttlSeconds);
      }
    } catch {
      this.logger.warn(`Redis error in revoke: failed to add token ${jti} to denylist`);
    }
  }

  // True when the token was revoked (EXISTS gives 1 or 0).
  async isRevoked(jti: string): Promise<boolean> {
    try {
      const exists = await this.redis.exists(revokedTokenKey(jti));
      return exists > 0;
    } catch {
      this.logger.warn(`Redis error in isRevoked: failed to check token ${jti} in denylist`);
      return false;
    }
  }

  // logout-all: remembers "now" (ms); every token issued before it is refused (see isRevokedForUser).
  async revokeAllForUser(userId: string): Promise<void> {
    try {
      await this.redis.set(
        revokedBeforeKey(userId),
        Date.now().toString(),
        'EX',
        this.revokedBeforeTtlSeconds,
      );
    } catch {
      this.logger.warn('Logout-all failed: Redis down');
    }
  }

  // True when the user did logout-all after the token was issued. A token without iatMs comes as 0, so it
  // is revoked too. No mark: 0 < 0 is false.
  async isRevokedForUser(userId: string, issuedAtMs: number): Promise<boolean> {
    try {
      const exist = await this.redis.get(revokedBeforeKey(userId));
      if (issuedAtMs < Number(exist)) {
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }
}
