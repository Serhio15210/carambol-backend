import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Delete, Get, HttpCode, Patch } from '@nestjs/common';
import { Auth } from '@/modules/auth/decorators/auth.decorator';
import { AllowBlocked } from '@/modules/auth/decorators/allow-blocked.decorator';
import { CurrentUser } from '@/modules/auth/decorators/current-user.decorator';
import { RequestUser } from '@/modules/auth/types/request-user.type';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { DeleteMeDto } from './dto/delete-me.dto';

// Все маршруты начинаются с /api/users (префикс /api задан в main.ts).
// @Auth() без ролей — пускаем любого залогиненного пользователя.
@Auth()
@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // GET /api/users/me   (a blocked user may read the profile to see blockedAt)
  @AllowBlocked()
  @Get('me')
  getMe(@CurrentUser() user: RequestUser) {
    return this.usersService.findById(user.id);
  }

  // PATCH /api/users/me
  @Patch('me')
  updateMe(@CurrentUser() user: RequestUser, @Body() body: UpdateProfileDto) {
    return this.usersService.updateProfile(user.id, body);
  }

  // DELETE /api/v1/users/me   body: { password }   (lesson 27: the right to erasure)
  // shortcut: a Google-only account has a random password, it must set one first (password reset),
  // a confirmation by Google ID token or SMS code would spare that, add one if users ask.
  @Delete('me')
  @HttpCode(204)
  deleteMe(@CurrentUser() user: RequestUser, @Body() body: DeleteMeDto) {
    return this.usersService.deleteMe(user.id, body.password);
  }
}
