import { createHash } from 'crypto';

// How long a reset link works. Short: links stay in mailboxes for years.
export const PASSWORD_RESET_TTL_SECONDS = 30 * 60;

// Redis keeps only a HASH of the token (like refresh tokens, lesson 8): a copy of Redis is not a set of
// working links. SHA-256 is enough here: a 32-byte random token cannot be guessed, bcrypt is for weak passwords.
export const passwordResetKey = (token: string) =>
  `password-reset:${createHash('sha256').update(token).digest('hex')}`;
