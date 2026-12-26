import { IsIn } from 'class-validator';
import { MEDIA_CONTENT_TYPES, type MediaContentType } from '../table-media';

export class CreateUploadUrlDto {
  /** MIME type of the file the browser is going to upload. @example image/jpeg */
  @IsIn(Object.keys(MEDIA_CONTENT_TYPES))
  contentType: MediaContentType;
}
