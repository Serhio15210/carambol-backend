import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsHexadecimal,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class RequestPasswordResetDto {
  // Stored in lower case (lesson 7), so the lookup must use lower case too.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  email: string;
}

export class ConfirmPasswordResetDto {
  // 32 random bytes as hex: exactly 64 characters.
  @IsHexadecimal()
  @Length(64, 64)
  token: string;

  // The same rules as at registration.
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  newPassword: string;
}

// Lesson 25: the token from the "confirm your email" link (same shape as the reset token).
export class ConfirmEmailDto {
  @IsHexadecimal()
  @Length(64, 64)
  token: string;
}

// Lesson 25: the 6-digit code from the SMS. A string: "007123" must keep its zeros.
export class ConfirmPhoneDto {
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code: string;
}
