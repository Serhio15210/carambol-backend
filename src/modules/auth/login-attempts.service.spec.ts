import { Redis } from 'ioredis';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';
import { LOGIN_MAX_FAILURES, LoginAttemptsService } from './login-attempts.service';

// A fake Redis that is down: every command fails the way ioredis fails with enableOfflineQueue false.
const deadRedis = () => {
  const down = () =>
    Promise.reject(new Error("Stream isn't writeable and enableOfflineQueue options is false"));
  return { get: down, ttl: down, incr: down, expire: down, del: down } as unknown as Redis;
};

describe('LoginAttemptsService: fail open (step 2b-2)', () => {
  it('Redis down: assertNotLocked lets the login go on', async () => {
    await expect(
      new LoginAttemptsService(deadRedis()).assertNotLocked('ivan', '1.2.3.4'),
    ).resolves.toBeUndefined();
  });

  it('Redis down: recordFailure and reset do not throw either', async () => {
    const attempts = new LoginAttemptsService(deadRedis());

    await expect(attempts.recordFailure('ivan', '1.2.3.4')).resolves.toBeUndefined();
    await expect(attempts.reset('ivan', '1.2.3.4')).resolves.toBeUndefined();
  });

  it('Redis UP and the login locked: the 429 is NOT swallowed by the fail-open catch', async () => {
    const redis = {
      get: () => Promise.resolve(String(LOGIN_MAX_FAILURES)),
      ttl: () => Promise.resolve(600),
    } as unknown as Redis;

    await expect(
      new LoginAttemptsService(redis).assertNotLocked('ivan', '1.2.3.4'),
    ).rejects.toBeInstanceOf(TooManyRequestsException);
  });
});
