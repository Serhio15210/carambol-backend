import { IsString, MaxLength, MinLength } from 'class-validator';

// DELETE /users/me: the password again. A stolen access token alone must not erase an account forever.
export class DeleteMeDto {
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password: string;
}
