import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Redis } from 'ioredis';
import { Repository } from 'typeorm';
import { REDIS } from '@/database/redis.module';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { OutboxEventType } from '@/modules/notifications/types/outbox-event-type.enum';
import { compare } from 'bcryptjs';
import { hashPassword } from '@/common/security/password';
import { User } from '@/modules/users/entities/user.entity';
import { UsersService } from '@/modules/users/users.service';
import { toPublicUser } from '@/modules/users/types/public-user.type';
import { SessionsService } from './sessions.service';
import { LoginAttemptsService } from './login-attempts.service';
import { PASSWORD_RESET_TTL_SECONDS, passwordResetKey } from './password-reset';
import {
  hashPhoneCode,
  loginCodeAttemptsKey,
  loginCodeKey,
  newPhoneCode,
  PHONE_CODE_MAX_ATTEMPTS,
  PHONE_CODE_TTL_SECONDS,
} from './phone-code';
import { TokenDenylistService } from './token-denylist.service';
import { VerificationService } from './verification.service';
import {
  GOOGLE_TOKEN_VERIFIER,
  GoogleProfile,
  GoogleTokenVerifier,
} from './google/google-token-verifier';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { AuthResponse, SessionMetadata } from './types/auth-response.type';
import { randomBytes } from 'crypto';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly sessionsService: SessionsService,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly denylist: TokenDenylistService,
    @Inject(REDIS) private readonly redis: Redis,
    @InjectRepository(OutboxEvent) private readonly outbox: Repository<OutboxEvent>,
    private readonly verification: VerificationService,
    @Inject(GOOGLE_TOKEN_VERIFIER) private readonly google: GoogleTokenVerifier,
  ) {}

  async register(dto: RegisterDto, metadata: SessionMetadata): Promise<AuthResponse> {
    const { password, ...profile } = dto;
    const passwordHash = await hashPassword(password);

    const user = await this.usersService.create({ ...profile, passwordHash });
    await this.sendVerifications(user);
    const tokens = await this.sessionsService.createSession(user, metadata);

    return { ...tokens, user: toPublicUser(user) };
  }

  // Brute-force limit (lesson 22): the lock is checked BEFORE bcrypt, only failures are counted (an
  // unknown login too, so the limit does not reveal which logins exist), a success resets the counter.
  async login(dto: LoginDto, metadata: SessionMetadata): Promise<AuthResponse> {
    const { login, password } = dto;
    const normalizedLogin = login.includes('@') ? login.trim().toLowerCase() : login.trim();
    await this.loginAttempts.assertNotLocked(normalizedLogin, metadata.ip ?? 'unknown');
    const user = await this.usersService.findByLoginWithPassword(normalizedLogin);
    const isPasswordValid = user && (await compare(password, user.passwordHash));
    if (!user || !isPasswordValid) {
      await this.loginAttempts.recordFailure(normalizedLogin, metadata.ip ?? 'unknown');
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.loginAttempts.reset(normalizedLogin, metadata.ip ?? 'unknown');

    const tokens = await this.sessionsService.createSession(user, metadata);
    return { ...tokens, user: toPublicUser(user) };
  }

  // Lesson 25: a reset link for the owner of this email. An unknown email returns quietly: the answer
  // is the same (no enumeration). Redis keeps the HASH of a crypto-random token for 30 minutes.
  // shortcut: no limit on how often a link may be requested (an attacker can flood a mailbox);
  // add the counter of lesson 22 per email when it matters.
  async requestPasswordReset(email: string): Promise<void> {
    const user = await this.usersService.findByLoginWithPassword(email);
    if (!user) {
      return;
    }
    const token = randomBytes(32).toString('hex');
    await this.redis.set(passwordResetKey(token), user.id, 'EX', PASSWORD_RESET_TTL_SECONDS);
    await this.outbox.insert({
      type: OutboxEventType.PasswordResetRequested,
      payload: { userId: user.id, token },
    });
  }

  // GETDEL reads and deletes in one atomic command, so a link works once even for two clicks at once.
  // Both kinds of tokens are revoked: refresh sessions in the database and access tokens (lesson 22).
  async confirmPasswordReset(token: string, newPassword: string): Promise<void> {
    const userId = await this.redis.getdel(passwordResetKey(token));
    if (!userId) {
      throw new BadRequestException('Invalid or expired token');
    }
    await this.usersService.updatePasswordHash(userId, await hashPassword(newPassword));
    await this.sessionsService.revokeAllForUser(userId);
    await this.denylist.revokeAllForUser(userId);
  }

  // Right after registration (lesson 25). The account already exists, so a failed send must not turn it
  // into a 500: log it and move on, the user presses "send again". Each send in its own try.
  private async sendVerifications(user: User): Promise<void> {
    if (user.email) {
      try {
        await this.verification.sendEmailVerification(user.id);
      } catch (error) {
        this.logger.warn(`Failed to send email verification for user ${user.id}: ${String(error)}`);
      }
    }
    if (user.phone) {
      try {
        await this.verification.sendPhoneCode(user.id);
      } catch (error) {
        this.logger.warn(`Failed to send phone verification for user ${user.id}: ${String(error)}`);
      }
    }
  }

  // Lesson 25: a login code goes only to a CONFIRMED phone (otherwise a stranger's number registered
  // here would let its owner's SMS open this account). Unknown or unconfirmed: quietly nothing, the
  // answer is the same 202 (no enumeration, like the password reset).
  // shortcut: no limit on how often a code may be requested (SMS cost money); add the counter of
  // lesson 22 per phone when it matters.
  async requestSmsLogin(phone: string): Promise<void> {
    const user = await this.usersService.findOneByPhone(phone);
    if (!user?.phoneVerifiedAt) {
      return;
    }
    const code = newPhoneCode();
    await this.redis.set(loginCodeKey(user.id), hashPhoneCode(code), 'EX', PHONE_CODE_TTL_SECONDS);
    await this.redis.del(loginCodeAttemptsKey(user.id));
    await this.outbox.insert({
      type: OutboxEventType.PhoneCodeRequested,
      payload: { userId: user.id, code, purpose: 'login' },
    });
  }

  // Anybody may call this, so every failure except the attempt limit is the same 400 (no enumeration).
  // The phone must be confirmed here too, not only when the code is sent (defense in depth).
  async loginWithSmsCode(
    phone: string,
    code: string,
    metadata: SessionMetadata,
  ): Promise<AuthResponse> {
    const user = await this.usersService.findOneByPhone(phone);
    if (!user?.phoneVerifiedAt) {
      throw new BadRequestException('Invalid or expired code');
    }
    const attemptsKey = loginCodeAttemptsKey(user.id);
    const codeKey = loginCodeKey(user.id);
    const attempts = await this.redis.incr(attemptsKey);
    await this.redis.expire(attemptsKey, PHONE_CODE_TTL_SECONDS, 'NX');
    if (attempts > PHONE_CODE_MAX_ATTEMPTS) {
      await this.redis.del(codeKey);
      throw new TooManyRequestsException('Too many attempts, code burned', PHONE_CODE_TTL_SECONDS);
    }
    if (hashPhoneCode(code) !== (await this.redis.get(codeKey))) {
      throw new BadRequestException('Invalid or expired code');
    }
    await this.redis.del(codeKey);
    await this.redis.del(attemptsKey);
    const tokens = await this.sessionsService.createSession(user, metadata);
    return { ...tokens, user: toPublicUser(user) };
  }

  // Sign in with Google (lesson 25): by sub first (an email can change), then link by email only when
  // Google vouches for it AND it is confirmed here (otherwise 409: the pre-hijacking attack).
  async loginWithGoogle(idToken: string, metadata: SessionMetadata): Promise<AuthResponse> {
    const profile = await this.google.verify(idToken);

    const user = await this.usersService.findOneByGoogleId(profile.sub);
    if (user) {
      const tokens = await this.sessionsService.createSession(user, metadata);
      return { ...tokens, user: toPublicUser(user) };
    }
    if (profile.email && profile.emailVerified) {
      const byEmail = await this.usersService.findOneByEmail(profile.email);
      if (byEmail) {
        if (byEmail.emailVerifiedAt) {
          await this.usersService.linkGoogle(byEmail.id, profile.sub);
          const tokens = await this.sessionsService.createSession(byEmail, metadata);
          return { ...tokens, user: toPublicUser(byEmail) };
        } else {
          throw new ConflictException('Email not verified');
        }
      }
    }
    return this.createGoogleUser(profile, metadata);
  }

  // A new account from a Google profile. The email is stored only when Google vouches for it (the column is
  // unique: an unproven address would lock out its real owner). No password: the hash of a random secret.
  private async createGoogleUser(
    profile: GoogleProfile,
    metadata: SessionMetadata,
  ): Promise<AuthResponse> {
    const userName = `google-${randomBytes(5).toString('hex')}`;
    const firstName = profile.givenName || 'Google';
    const lastName = profile.familyName || 'User';
    const email = profile.email && profile.emailVerified ? profile.email : null;
    const emailVerifiedAt = email ? new Date() : null;
    const passwordHash = await hashPassword(randomBytes(32).toString('hex'));
    const user = await this.usersService.create({
      userName,
      firstName,
      lastName,
      email,
      emailVerifiedAt,
      phone: null,
      googleId: profile.sub,
      passwordHash,
    });

    const tokens = await this.sessionsService.createSession(user, metadata);
    return { ...tokens, user: toPublicUser(user) };
  }
}
