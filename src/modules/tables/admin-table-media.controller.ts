import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Auth } from '@/modules/auth/decorators/auth.decorator';
import { UserRole } from '@/modules/users/types/user-role.enum';
import { CreateUploadUrlDto } from './dto/create-upload-url.dto';
import { TableMediaService } from './table-media.service';

// Photos and videos of a table; admins manage the tables, so they manage their media too.
@Auth(UserRole.ADMIN, UserRole.SUPERADMIN)
@ApiTags('admin: tables')
@Controller('admin/tables/:tableId/media')
export class AdminTableMediaController {
  constructor(private readonly media: TableMediaService) {}

  // POST /api/v1/admin/tables/:tableId/media/upload-url   { contentType }  -> 201 { mediaId, uploadUrl, expiresAt }
  @Post('upload-url')
  createUploadUrl(
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Body() body: CreateUploadUrlDto,
  ) {
    return this.media.createUploadUrl(tableId, body.contentType);
  }

  // POST /api/v1/admin/tables/:tableId/media/:mediaId/confirm   -> 200 the media, now ready
  // The browser says "uploaded"; the server checks S3 itself before believing it.
  @Post(':mediaId/confirm')
  @HttpCode(HttpStatus.OK)
  confirmUpload(
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
  ) {
    return this.media.confirmUpload(tableId, mediaId);
  }

  // DELETE /api/v1/admin/tables/:tableId/media/:mediaId   -> 204
  @Delete(':mediaId')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteMedia(
    @Param('tableId', ParseUUIDPipe) tableId: string,
    @Param('mediaId', ParseUUIDPipe) mediaId: string,
  ) {
    return this.media.deleteMedia(tableId, mediaId);
  }
}
