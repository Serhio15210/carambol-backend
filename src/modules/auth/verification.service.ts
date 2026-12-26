import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Redis } from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { UsersService } from '@/modules/users/users.service';
import { EMAIL_VERIFY_TTL_SECONDS, emailVerifyKey } from './email-verification';
import {
  hashPhoneCode,
  newPhoneCode,
  PHONE_CODE_MAX_ATTEMPTS,
  PHONE_CODE_TTL_SECONDS,
  phoneCodeAttemptsKey,
  phoneCodeKey,
} from './phone-code';
import { randomBytes } from 'crypto';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';

// Lesson 25: proving that the user owns the email address (and, next, the phone).
@Injectable()
export class VerificationService {
  constructor(
    private readonly usersService: UsersService,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(OutboxEvent) private readonly outbox: Repository<OutboxEvent>,
  ) {}

  // The caller is logged in and asks about the OWN email, so the answers are clear (400, 409), unlike
  // the anonymous password reset, which must not reveal whether an account exists.
  async sendEmailVerification(userId: string): Promise<void> {
    const user = await this.usersService.findOneById(userId);
    if (!user?.email) {
      throw new BadRequestException('User email not found');
    }
    if (user.emailVerifiedAt) {
      throw new ConflictException('Email already verified');
    }
    const token = randomBytes(32).toString('hex');
    await this.redis.set(emailVerifyKey(token), userId, 'EX', EMAIL_VERIFY_TTL_SECONDS);
    await this.outbox.insert({
      type: OutboxEventType.EmailVerificationRequested,
      payload: { userId, token },
    });
  }

  // Not behind @Auth: the link may be opened on another device. The token itself names the user.
  async confirmEmail(token: string): Promise<void> {
    const userId = await this.redis.getdel(emailVerifyKey(token));
    if (!userId) {
      throw new BadRequestException('Invalid or expired token');
    }
    await this.usersService.markEmailVerified(userId);
  }

  // A new code replaces the old one and gives a fresh set of attempts.
  // shortcut: no limit on how often a code may be requested (SMS cost money); add the counter of
  // lesson 22 per user when it matters.
  async sendPhoneCode(userId: string): Promise<void> {
    const user = await this.usersService.findById(userId);
    if (!user.phone) {
      throw new BadRequestException('No phone number in the profile');
    }
    if (user.phoneVerifiedAt) {
      throw new ConflictException('Phone already verified');
    }
    const code = newPhoneCode();
    await this.redis.set(phoneCodeKey(userId), hashPhoneCode(code), 'EX', PHONE_CODE_TTL_SECONDS);
    await this.redis.del(phoneCodeAttemptsKey(userId));
    await this.outbox.insert({
      type: OutboxEventType.PhoneCodeRequested,
      payload: { userId, code, purpose: 'verify' },
    });
  }

  // 6 digits = 1 000 000 variants, so: count the attempt BEFORE comparing (INCR is atomic), and after
  // the limit burn the code, so the old guesses lose their value and a new code is needed.
  async confirmPhone(userId: string, code: string): Promise<void> {
    const attempts = await this.redis.incr(phoneCodeAttemptsKey(userId));
    await this.redis.expire(phoneCodeAttemptsKey(userId), PHONE_CODE_TTL_SECONDS, 'NX');
    if (attempts > PHONE_CODE_MAX_ATTEMPTS) {
      await this.redis.del(phoneCodeKey(userId));
      throw new TooManyRequestsException(
        'Too many attempts, request a new code',
        PHONE_CODE_TTL_SECONDS,
      );
    }
    const stored = await this.redis.get(phoneCodeKey(userId));
    if (!stored || stored !== hashPhoneCode(code)) {
      throw new BadRequestException('Invalid code');
    }
    await this.redis.del(phoneCodeKey(userId));
    await this.redis.del(phoneCodeAttemptsKey(userId));
    await this.usersService.markPhoneVerified(userId);
  }
}
