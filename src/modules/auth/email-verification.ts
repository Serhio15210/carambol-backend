import { createHash } from 'crypto';

// Longer than a reset link: proving an address is not urgent, and the risk is lower.
export const EMAIL_VERIFY_TTL_SECONDS = 24 * 60 * 60;

// The same idea as passwordResetKey: Redis holds only the hash of the token.
export const emailVerifyKey = (token: string) =>
  `email-verify:${createHash('sha256').update(token).digest('hex')}`;
