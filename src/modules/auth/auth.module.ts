import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule, JwtModuleOptions } from '@nestjs/jwt';
import { OutboxEvent } from '@/modules/notifications/entities/outbox-event.entity';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersModule } from '@/modules/users/users.module';
import { AuthSession } from './entities/auth-session.entity';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionsService } from './sessions.service';
import { JwtStrategy } from './jwt.strategy';
import { LoginAttemptsService } from './login-attempts.service';
import { VerificationService } from './verification.service';
import { GOOGLE_TOKEN_VERIFIER } from './google/google-token-verifier';
import { GoogleAuthLibraryVerifier } from './google/google-auth-library.verifier';
import { TokenDenylistService } from './token-denylist.service';

@Module({
  imports: [
    // Модуль Auth зависит от модуля Users: получает доступ к экспортированному UsersService.
    UsersModule,
    PassportModule,
    TypeOrmModule.forFeature([AuthSession, OutboxEvent]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService): JwtModuleOptions => ({
        secret: config.getOrThrow<string>('jwt.secret'),
        signOptions: {
          expiresIn: config.getOrThrow<string>('jwt.accessExpiresIn') as NonNullable<
            JwtModuleOptions['signOptions']
          >['expiresIn'],
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    VerificationService,
    { provide: GOOGLE_TOKEN_VERIFIER, useClass: GoogleAuthLibraryVerifier },
    SessionsService,
    JwtStrategy,
    LoginAttemptsService,
    TokenDenylistService,
  ],
  // The WebSocket gateway (lesson 24) checks tokens the same way as HTTP: same JwtService, same validate().
  exports: [JwtModule, JwtStrategy],
})
export class AuthModule {}
