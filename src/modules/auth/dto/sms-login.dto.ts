import { Transform } from 'class-transformer';
import { IsPhoneNumber, Matches } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class RequestSmsLoginDto {
  // E.164, as at registration: +380501234567
  @Transform(trimmed)
  @IsPhoneNumber()
  phone: string;
}

export class SmsLoginDto extends RequestSmsLoginDto {
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;
}
