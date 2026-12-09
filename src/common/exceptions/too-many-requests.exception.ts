import { HttpException, HttpStatus } from '@nestjs/common';

// 429 with the number of seconds the client should wait. AllExceptionsFilter turns
// retryAfterSeconds into the standard Retry-After header.
export class TooManyRequestsException extends HttpException {
  constructor(
    message: string,
    readonly retryAfterSeconds: number,
  ) {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
