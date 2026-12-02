import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UserRole } from '@/modules/users/types/user-role.enum';
import { UsersService } from '@/modules/users/users.service';
import { JwtStrategy } from './jwt.strategy';
import { TokenDenylistService } from './token-denylist.service';

describe('JwtStrategy.validate', () => {
  const findOneById = jest.fn();
  const isRevoked = jest.fn();
  const isRevokedForUser = jest.fn();
  let strategy: JwtStrategy;

  beforeEach(() => {
    jest.resetAllMocks();
    isRevoked.mockResolvedValue(false);
    isRevokedForUser.mockResolvedValue(false);
    strategy = new JwtStrategy(
      { getOrThrow: () => 'test-secret' } as unknown as ConfigService,
      { findOneById } as unknown as UsersService,
      { isRevoked, isRevokedForUser } as unknown as TokenDenylistService,
    );
  });

  it('returns the id and role of an existing user', async () => {
    findOneById.mockResolvedValue({ id: 'u1', role: UserRole.USER, blockedAt: null });

    const result = await strategy.validate({ sub: 'u1', role: UserRole.USER });

    expect(result).toEqual({ id: 'u1', role: UserRole.USER, isBlocked: false });
  });

  it('uses the CURRENT role from the database, not the role inside the token', async () => {
    // the token was issued when the user was an admin, but they were demoted since
    findOneById.mockResolvedValue({ id: 'u1', role: UserRole.USER, blockedAt: null });

    const result = await strategy.validate({ sub: 'u1', role: UserRole.ADMIN });

    expect(result.role).toBe(UserRole.USER);
  });

  it('rejects a token of a user who no longer exists', async () => {
    findOneById.mockResolvedValue(null);

    await expect(
      Promise.resolve(strategy.validate({ sub: 'u1', role: UserRole.USER })),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('keeps a blocked user authenticated but marks them as blocked', async () => {
    findOneById.mockResolvedValue({ id: 'u1', role: UserRole.USER, blockedAt: new Date() });

    const result = await strategy.validate({ sub: 'u1', role: UserRole.USER });

    expect(result.isBlocked).toBe(true);
  });

  describe('step 4a: revoked tokens', () => {
    const payload = { sub: 'u1', role: UserRole.USER, jti: 'token-1', exp: 2_000_000_000 };

    it('a revoked token is a 401, and the database is not even asked', async () => {
      isRevoked.mockResolvedValue(true);

      await expect(strategy.validate(payload)).rejects.toBeInstanceOf(UnauthorizedException);

      expect(isRevoked).toHaveBeenCalledWith('token-1');
      expect(findOneById).not.toHaveBeenCalled();
    });

    it('a token that is not revoked passes, and its id and expiry reach the request (for logout)', async () => {
      findOneById.mockResolvedValue({ id: 'u1', role: UserRole.USER, blockedAt: null });

      const result = await strategy.validate(payload);

      expect(result).toEqual({
        id: 'u1',
        role: UserRole.USER,
        isBlocked: false,
        tokenId: 'token-1',
        tokenExpiresAt: 2_000_000_000,
      });
    });

    it('an old token without jti cannot be revoked: it passes without asking the denylist', async () => {
      findOneById.mockResolvedValue({ id: 'u1', role: UserRole.USER, blockedAt: null });

      await strategy.validate({ sub: 'u1', role: UserRole.USER });

      expect(isRevoked).not.toHaveBeenCalled();
    });
  });

  describe('step 4b: logout-all', () => {
    it("a token issued before the user's logout-all is a 401, without asking the database", async () => {
      isRevokedForUser.mockResolvedValue(true);

      await expect(
        strategy.validate({ sub: 'u1', role: UserRole.USER, jti: 't1', iatMs: 1_000 }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(isRevokedForUser).toHaveBeenCalledWith('u1', 1_000);
      expect(findOneById).not.toHaveBeenCalled();
    });

    it('a token without iatMs (issued before step 4b) counts as issued at 0: logout-all revokes it too', async () => {
      isRevokedForUser.mockResolvedValue(true);

      await expect(
        strategy.validate({ sub: 'u1', role: UserRole.USER, jti: 't1' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(isRevokedForUser).toHaveBeenCalledWith('u1', 0);
    });
  });
});
