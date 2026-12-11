import { OUTBOX_MAX_ATTEMPTS, retryDelayMs } from './retry-policy';

describe('retryDelayMs', () => {
  it('doubles the pause: 1, 2, 4, 8 minutes', () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([60_000, 120_000, 240_000, 480_000]);
  });

  it('gives up after 5 attempts', () => {
    expect(OUTBOX_MAX_ATTEMPTS).toBe(5);
  });
});
