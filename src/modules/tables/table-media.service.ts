import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Not, Repository } from 'typeorm';
import { STORAGE_GATEWAY, type StorageGateway } from '@/modules/storage/storage-gateway';
import { BilliardTablesService } from './billiard-tables.service';
import { TableMedia } from './entities/table-media.entity';
import {
  DOWNLOAD_URL_TTL_SECONDS,
  inspectImage,
  MAX_MEDIA_BYTES,
  MEDIA_HEAD_BYTES,
  MEDIA_CLEANUP_BATCH,
  MEDIA_CONTENT_TYPES,
  type MediaContentType,
  STALE_UPLOAD_MS,
  UPLOAD_URL_TTL_SECONDS,
} from './table-media';
import { TableMediaStatus } from './types/table-media-status.enum';
import { TableMediaView } from './types/table-media-view.type';
import { UploadTicket } from './types/upload-ticket.type';

@Injectable()
export class TableMediaService {
  private readonly logger = new Logger(TableMediaService.name);

  constructor(
    @InjectRepository(TableMedia) private readonly mediaRepository: Repository<TableMedia>,
    private readonly tables: BilliardTablesService,
    @Inject(STORAGE_GATEWAY) private readonly storage: StorageGateway,
  ) {}

  // Step 1 of an upload: the browser asks for a URL, we remember what we promised, S3 gets the file.
  // The row is written BEFORE the URL is signed: every URL we hand out has a row, so confirm can check
  // the key and the cleanup job can find uploads that were never confirmed. Signing needs no network.
  async createUploadUrl(
    tableId: string,
    contentType: MediaContentType,
    now = new Date(),
  ): Promise<UploadTicket> {
    await this.tables.findById(tableId);

    const key = `tables/${tableId}/${randomUUID()}.${MEDIA_CONTENT_TYPES[contentType]}`;
    const media = this.mediaRepository.create({ tableId, key, contentType });
    await this.mediaRepository.save(media);
    const uploadUrl = await this.storage.presignUpload({
      key,
      contentType,
      expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
    });
    return {
      mediaId: media.id,
      uploadUrl,
      expiresAt: new Date(now.getTime() + UPLOAD_URL_TTL_SECONDS * 1000),
    };
  }

  // Step 2 of an upload: the browser says "uploaded". Its word is a signal, not proof: S3 is asked.
  // A repeated or simultaneous confirm is safe: only a pending row becomes ready, and "0 rows changed"
  // means someone else confirmed it first. Errors of S3 itself are not caught (500, not "no file").
  async confirmUpload(tableId: string, mediaId: string): Promise<TableMedia> {
    const media = await this.mediaRepository.findOneBy({ id: mediaId, tableId });
    if (!media) {
      throw new NotFoundException('Media not found');
    }
    if (media.status === TableMediaStatus.READY) {
      return media;
    }
    const head = await this.storage.head(media.key);
    if (!head) {
      throw new ConflictException('No file uploaded yet');
    }
    if (head.sizeBytes > MAX_MEDIA_BYTES) {
      await this.storage.delete(media.key);
      throw new BadRequestException('Uploaded file is too large');
    }
    // The browser only DECLARED the type: the first bytes show what the file really is. This goes after
    // the size check, because HEAD downloads nothing and this reads up to MEDIA_HEAD_BYTES.
    const sizeHead = await this.storage.readHead(media.key, MEDIA_HEAD_BYTES);
    const image = inspectImage(sizeHead);
    if (!image || MEDIA_CONTENT_TYPES[media.contentType as MediaContentType] !== image.type) {
      await this.storage.delete(media.key);
      throw new BadRequestException('Uploaded file is not a supported image type');
    }
    const update = await this.mediaRepository.update(
      { status: TableMediaStatus.PENDING, id: mediaId },
      { status: TableMediaStatus.READY, width: image.width, height: image.height },
    );
    if (update.affected === 0) {
      const updatedMedia = await this.mediaRepository.findOneBy({ id: mediaId, tableId });
      if (updatedMedia?.status === TableMediaStatus.READY) {
        return updatedMedia;
      }
      throw new ConflictException('Media status was updated by another process');
    }
    return { ...media, status: TableMediaStatus.READY, width: image.width, height: image.height };
  }

  // The gallery: confirmed media only (a pending row may have no file yet), oldest first.
  // Signing is local (no request to S3), so a URL per item costs nothing. The caller has already
  // checked the table (GET /tables/:id loads it first), so it is not loaded twice here.
  async findGallery(tableId: string): Promise<TableMediaView[]> {
    const items = await this.mediaRepository.find({
      where: { tableId, status: TableMediaStatus.READY },
      order: { createdAt: 'ASC' },
    });
    return Promise.all(
      items.map(async (item) => ({
        id: item.id,
        contentType: item.contentType,
        width: item.width,
        height: item.height,
        url: await this.storage.presignDownload({
          key: item.key,
          expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
        }),
        createdAt: item.createdAt,
      })),
    );
  }

  // Two systems, no common transaction: mark the row "deleting" (hidden, one owner), delete the file,
  // only then the row. A failure in between leaves a "deleting" row, and the cleanup job finishes it.
  async deleteMedia(tableId: string, mediaId: string): Promise<void> {
    const media = await this.mediaRepository.findOneBy({ id: mediaId, tableId });
    if (!media) {
      throw new NotFoundException('Media was not found');
    }
    const updated = await this.mediaRepository.update(
      { id: mediaId, status: Not(TableMediaStatus.DELETING) },
      { status: TableMediaStatus.DELETING },
    );
    if (updated.affected === 0) {
      throw new NotFoundException('File is already deleted');
    }
    try {
      await this.storage.delete(media.key);
    } catch (e) {
      this.logger.warn(
        `Media ${mediaId}: file ${media.key} not deleted yet, the cleanup job retries: ${String(e)}`,
      );
      return;
    }
    await this.mediaRepository.delete({
      id: mediaId,
      status: TableMediaStatus.DELETING,
    });
  }

  // The cleanup job (TableMediaJobs, every 10 minutes, one copy at a time). Abandoned uploads are
  // marked "deleting" first, so a late confirm cannot revive a row whose file is being deleted.
  // A file S3 refuses to delete keeps its row for the next run; the batch is limited in SQL.
  async cleanUpMedia(now: Date): Promise<number> {
    await this.mediaRepository.update(
      {
        status: TableMediaStatus.PENDING,
        createdAt: LessThanOrEqual(new Date(now.getTime() - STALE_UPLOAD_MS)),
      },
      { status: TableMediaStatus.DELETING },
    );
    const deletingRows = await this.mediaRepository.find({
      where: { status: TableMediaStatus.DELETING },
      order: { createdAt: 'ASC' },
      take: MEDIA_CLEANUP_BATCH,
    });
    let deletedCount = 0;
    for (const media of deletingRows) {
      try {
        await this.storage.delete(media.key);
      } catch (e) {
        this.logger.warn(
          `Media ${media.id}: file ${media.key} not deleted yet, the cleanup job retries: ${String(e)}`,
        );
        continue;
      }
      const result = await this.mediaRepository.delete({
        id: media.id,
        status: TableMediaStatus.DELETING,
      });
      if (result.affected === 1) {
        deletedCount++;
      } else {
        this.logger.warn(
          `Media ${media.id}: row was not deleted, status changed by another process`,
        );
      }
    }
    return deletedCount;
  }
}
