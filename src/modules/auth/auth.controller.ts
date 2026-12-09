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

  private toMetadata(ip: string, userAgent?: string): SessionMetadata {
    return { ip: ip || null, userAgent: userAgent?.slice(0, 512) ?? null };
  }
}
