import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtPayload } from './types/jwt-payload.type';
import { UsersService } from '@/modules/users/users.service';
import { TokenDenylistService } from './token-denylist.service';
import { RequestUser } from './types/request-user.type';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly usersService: UsersService,
    private readonly denylist: TokenDenylistService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('jwt.secret'),
    });
  }

  // Runs on every request: role and block status always come from the database.
  // A deleted (not found) user gets 401 at once; a blocked one stays authenticated,
  // and BlockedUserGuard limits what they may call.
  // A revoked token (lesson 22) is a 401, checked BEFORE the database so it costs no query.
  // Old tokens without jti cannot be revoked and simply pass.
  // logout-all (lesson 22): a token issued before the user's mark is a 401, also before the database.
  async validate(payload: JwtPayload): Promise<RequestUser> {
    if (payload.jti && payload.exp) {
      if (await this.denylist.isRevoked(payload.jti)) {
        throw new UnauthorizedException('Access denied');
      }
    }
    if (await this.denylist.isRevokedForUser(payload.sub, payload.iatMs || 0)) {
      throw new UnauthorizedException('Access denied');
    }
    const user = await this.usersService.findOneById(payload.sub);
    if (!user) {
      throw new UnauthorizedException('Access denied');
    }

    return {
      id: user.id,
      role: user.role,
      isBlocked: user.blockedAt !== null,
      tokenId: payload.jti,
      tokenExpiresAt: payload.exp,
    };
  }
}
