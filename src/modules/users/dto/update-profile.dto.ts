import { IsOptional, IsString, MinLength } from 'class-validator';

// DTO (Data Transfer Object) описывает, какие поля клиент может прислать.
// ValidationPipe проверяет body по этим декораторам ещё ДО вызова контроллера.
// Поля role и passwordHash здесь нет, поэтому изменить их через этот эндпоинт нельзя:
// whitelist вырежет их из body, а forbidNonWhitelisted вернёт 400.
// email and phone are NOT here (lesson 25): they are channels that prove ownership of the account
// (password reset, SMS login). Changing them through a plain PATCH is the classic account takeover chain:
// stolen session -> new email -> password reset. forbidNonWhitelisted answers 400.
// shortcut: there is no way to change them at all; add a flow (password again + confirm the new
// address + notify the old one) when the product needs it.
export class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  userName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  firstName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  lastName?: string;
}
