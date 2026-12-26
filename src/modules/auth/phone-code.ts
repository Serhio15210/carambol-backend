import { createHash, randomInt } from 'crypto';

// A code lives 10 minutes and allows 5 tries: 5 guesses out of 1 000 000 = 0.0005% for an attacker.
export const PHONE_CODE_TTL_SECONDS = 10 * 60;
export const PHONE_CODE_MAX_ATTEMPTS = 5;

// The key is the USER, not the code: 6 digits are too few to be unique between people.
export const phoneCodeKey = (userId: string) => `phone-code:${userId}`;
export const phoneCodeAttemptsKey = (userId: string) => `phone-code-attempts:${userId}`;

// Login by SMS (lesson 25): its own keys, so a "confirm your phone" code cannot log in and vice versa.
export const loginCodeKey = (userId: string) => `login-code:${userId}`;
export const loginCodeAttemptsKey = (userId: string) => `login-code-attempts:${userId}`;

// crypto.randomInt, not Math.random. padStart keeps leading zeros: 7 -> "000007".
export const newPhoneCode = () => randomInt(0, 1_000_000).toString().padStart(6, '0');

export const hashPhoneCode = (code: string) => createHash('sha256').update(code).digest('hex');
