import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Headers, HttpCode, HttpStatus, Ip, Post } from '@nestjs/common';
import { AuthService } from './auth.service';
import { SessionsService } from './sessions.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { Auth } from './decorators/auth.decorator';
import { AllowBlocked } from './decorators/allow-blocked.decorator';
import { CurrentUser } from './decorators/current-user.decorator';
import { RequestUser } from './types/request-user.type';
import { SessionMetadata } from './types/auth-response.type';
import {
  ConfirmEmailDto,
  ConfirmPhoneDto,
  ConfirmPasswordResetDto,
  RequestPasswordResetDto,
} from './dto/password-reset.dto';
import { VerificationService } from './verification.service';
import { RequestSmsLoginDto, SmsLoginDto } from './dto/sms-login.dto';
import { GoogleLoginDto } from './dto/google-login.dto';
import { TokenDenylistService } from './token-denylist.service';

// Сравни с Express:
//   router.post('/auth/login', (req, res) => { ... })
// Здесь то же самое, только маршрут задают декораторы, body уже провалидирован,
// а возвращаемое значение Nest сам превратит в JSON-ответ.
@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessionsService: SessionsService,
    private readonly denylist: TokenDenylistService,
    private readonly verification: VerificationService,
  ) {}

  // POST /api/auth/register
  @Post('register')
  register(@Body() body: RegisterDto, @Ip() ip: string, @Headers('user-agent') userAgent?: string) {
    return this.authService.register(body, this.toMetadata(ip, userAgent));
  }

  // POST /api/auth/login
  // По умолчанию POST отвечает 201 Created, но при логине ничего не создаётся
  // с точки зрения клиента, поэтому возвращаем 200.
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() body: LoginDto, @Ip() ip: string, @Headers('user-agent') userAgent?: string) {
    return this.authService.login(body, this.toMetadata(ip, userAgent));
  }

  // POST /api/auth/refresh   body: { refreshToken }
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() body: RefreshTokenDto) {
    return this.sessionsService.refresh(body.refreshToken);
  }

  // POST /api/v1/auth/logout   Authorization: Bearer <access>, body: { refreshToken }
  // Log out on this device: the refresh session is deleted AND this access token is revoked at once
  // (lesson 22), instead of living on until it expires.
  @Auth()
  @AllowBlocked()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Body() body: RefreshTokenDto, @CurrentUser() user: RequestUser): Promise<void> {
    await this.sessionsService.revoke(body.refreshToken);
    if (user.tokenId && user.tokenExpiresAt) {
      await this.denylist.revoke(user.tokenId, user.tokenExpiresAt);
    }
  }

  // POST /api/auth/logout-all — выйти на всех устройствах (нужен access-токен)
  @Auth()
  @AllowBlocked()
  @Post('logout-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logoutAll(@CurrentUser() user: RequestUser): Promise<void> {
    await this.sessionsService.revokeAllForUser(user.id);
    await this.denylist.revokeAllForUser(user.id); // every access token issued until now (lesson 22)
  }

  // POST /api/v1/auth/password-reset   body: { email }
  // 202 for ANY email: the answer must not tell whether an account exists (lesson 25).
  @Post('password-reset')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestPasswordReset(@Body() body: RequestPasswordResetDto): Promise<{ message: string }> {
    await this.authService.requestPasswordReset(body.email);
    return { message: 'If an account with this email exists, a reset link has been sent' };
  }

  // POST /api/v1/auth/password-reset/confirm   body: { token, newPassword }
  @Post('password-reset/confirm')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmPasswordReset(@Body() body: ConfirmPasswordResetDto): Promise<void> {
    return this.authService.confirmPasswordReset(body.token, body.newPassword);
  }

  // POST /api/v1/auth/verify-email/send   Authorization: Bearer <access>
  @Auth()
  @Post('verify-email/send')
  @HttpCode(HttpStatus.ACCEPTED)
  async sendEmailVerification(@CurrentUser() user: RequestUser): Promise<void> {
    await this.verification.sendEmailVerification(user.id);
  }

  // POST /api/v1/auth/verify-email   body: { token }   (no login needed: the token names the user)
  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmEmail(@Body() body: ConfirmEmailDto): Promise<void> {
    return this.verification.confirmEmail(body.token);
  }

  // POST /api/v1/auth/verify-phone/send   Authorization: Bearer <access>
  @Auth()
  @Post('verify-phone/send')
  @HttpCode(HttpStatus.ACCEPTED)
  async sendPhoneCode(@CurrentUser() user: RequestUser): Promise<void> {
    await this.verification.sendPhoneCode(user.id);
  }

  // POST /api/v1/auth/verify-phone   Authorization: Bearer <access>, body: { code }
  // Behind @Auth: the code is bound to the user, and 6 digits alone could not name one.
  @Auth()
  @Post('verify-phone')
  @HttpCode(HttpStatus.NO_CONTENT)
  confirmPhone(@CurrentUser() user: RequestUser, @Body() body: ConfirmPhoneDto): Promise<void> {
    return this.verification.confirmPhone(user.id, body.code);
  }

  // POST /api/v1/auth/login/sms/send   body: { phone }
  // 202 for ANY phone: the answer must not tell whether the number is registered.
  @Post('login/sms/send')
  @HttpCode(HttpStatus.ACCEPTED)
  async requestSmsLogin(@Body() body: RequestSmsLoginDto): Promise<{ message: string }> {
    await this.authService.requestSmsLogin(body.phone);
    return { message: 'If this phone is registered and confirmed, a code has been sent' };
  }

  // POST /api/v1/auth/login/sms   body: { phone, code }  ->  the same answer as POST /auth/login
  @Post('login/sms')
  @HttpCode(HttpStatus.OK)
  loginWithSmsCode(
    @Body() body: SmsLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.loginWithSmsCode(body.phone, body.code, this.toMetadata(ip, userAgent));
  }

  // POST /api/v1/auth/google   body: { idToken }  ->  the same answer as POST /auth/login
  @Post('google')
  @HttpCode(HttpStatus.OK)
  loginWithGoogle(
    @Body() body: GoogleLoginDto,
    @Ip() ip: string,
    @Headers('user-agent') userAgent?: string,
  ) {
    return this.authService.loginWithGoogle(body.idToken, this.toMetadata(ip, userAgent));
  }

  private toMetadata(ip: string, userAgent?: string): SessionMetadata {
    return { ip: ip || null, userAgent: userAgent?.slice(0, 512) ?? null };
  }
}
