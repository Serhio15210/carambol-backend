// How the outbox worker retries a failed event: 1, 2, 4, 8 minutes, then it gives up.
// shortcut: no random jitter, add it when many events can fail at the same second.
export const OUTBOX_MAX_ATTEMPTS = 5;

// The pause after the `attempts`-th failed attempt (attempts >= 1).
export function retryDelayMs(attempts: number): number {
  return 60_000 * 2 ** (attempts - 1);
}
