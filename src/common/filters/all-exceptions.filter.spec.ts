import { ArgumentsHost, BadRequestException, Logger, NotFoundException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { TooManyRequestsException } from '@/common/exceptions/too-many-requests.exception';
import { AllExceptionsFilter } from './all-exceptions.filter';

const run = (exception: unknown) => {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const setHeader = jest.fn();
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ method: 'POST', url: '/api/x' }),
      getResponse: () => ({ status, setHeader }),
    }),
  } as unknown as ArgumentsHost;

  new AllExceptionsFilter().catch(exception, host);

  return {
    status: status.mock.calls[0][0] as number,
    body: json.mock.calls[0][0] as Record<string, unknown>,
    headers: Object.fromEntries(setHeader.mock.calls as [string, string][]),
  };
};

describe('AllExceptionsFilter', () => {
  it('keeps validation messages as an array', () => {
    const { status, body } = run(new BadRequestException(['email must be an email', 'too short']));
    expect(status).toBe(400);
    expect(body.message).toEqual(['email must be an email', 'too short']);
    expect(body.error).toBe('Bad Request');
  });

  it('a 429 carries Retry-After in seconds; other errors do not', () => {
    const locked = run(new TooManyRequestsException('Too many attempts', 840));
    expect(locked.status).toBe(429);
    expect(locked.headers).toEqual({ 'Retry-After': '840' });
    expect(locked.body.message).toEqual(['Too many attempts']);

    expect(run(new NotFoundException('x')).headers).toEqual({});
  });

  it('wraps a plain string message into an array', () => {
    const { status, body } = run(new NotFoundException('User 1 not found'));
    expect(status).toBe(404);
    expect(body.message).toEqual(['User 1 not found']);
  });

  it('maps a unique violation to 409', () => {
    const driverError = Object.assign(new Error('duplicate key'), { code: '23505' });
    const { status } = run(new QueryFailedError('INSERT', [], driverError));
    expect(status).toBe(409);
  });

  it.each([
    ['23503', 'a foreign key violation'],
    ['23P01', 'an exclusion violation (two bookings overlap)'],
    ['40P01', 'a deadlock between two simultaneous bookings'],
  ])('maps %s (%s) to 409', (code) => {
    const driverError = Object.assign(new Error('conflict'), { code });
    const { status } = run(new QueryFailedError('INSERT', [], driverError));
    expect(status).toBe(409);
  });

  it('does not turn other database errors into 409 (e.g. 23514 check violation stays 500)', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const driverError = Object.assign(new Error('check'), { code: '23514' });
    const { status } = run(new QueryFailedError('INSERT', [], driverError));
    expect(status).toBe(500);
  });

  it('hides unexpected errors behind a generic 500', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const { status, body } = run(new Error('db password is hunter2'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('hunter2');
    expect(body.message).toEqual(['Internal server error']);
  });
});
