import { UserRole } from '@/modules/users/types/user-role.enum';

// Объект, который JwtStrategy кладёт в request.user после проверки токена.
export type RequestUser = {
  id: string;
  role: UserRole;
  // A blocked user is still authenticated; BlockedUserGuard decides what they may call.
  isBlocked: boolean;
  // The access token of THIS request (lesson 22: logout revokes it). Absent for old tokens without jti.
  tokenId?: string;
  tokenExpiresAt?: number;
};
