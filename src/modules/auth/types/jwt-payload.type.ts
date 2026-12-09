import { UserRole } from '@/modules/users/types/user-role.enum';

// Что лежит внутри access-токена. JWT НЕ шифруется: любой может
// раскодировать его на jwt.io. Поэтому кладём только id и роль, без личных данных.
// sub (subject) — стандартное имя поля «кому выдан токен».
export type JwtPayload = {
  sub: string;
  role: UserRole;
  // JWT ID: a unique id of this token, so that one token can be revoked (lesson 22). Missing in
  // tokens issued before lesson 22; those simply live until they expire.
  jti?: string;
  // When the token was issued, in MILLISECONDS (lesson 22, logout-all). The standard iat below is in
  // seconds: a login in the same second right after logout-all would look "older" than the cut-off.
  iatMs?: number;
  // Set by the JWT library when signing: issued at / expires at, in SECONDS since 1970.
  iat?: number;
  exp?: number;
};
