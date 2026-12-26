import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  NotFound,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { StorageGateway, StoredObject } from './storage-gateway';

@Injectable()
export class S3StorageGateway implements StorageGateway {
  private client?: S3Client;

  constructor(private readonly config: ConfigService) {}

  private get bucket(): string {
    return this.config.get<string>('storage.bucket') ?? '';
  }

  // Created on first use: the application starts without AWS keys (only uploads need them).
  private get s3(): S3Client {
    const region = this.config.get<string>('storage.region');
    const accessKeyId = this.config.get<string>('storage.accessKeyId');
    const secretAccessKey = this.config.get<string>('storage.secretAccessKey');
    if (!region || !this.bucket || !accessKeyId || !secretAccessKey) {
      throw new ServiceUnavailableException('File storage is not configured (AWS_*)');
    }
    this.client ??= new S3Client({ region, credentials: { accessKeyId, secretAccessKey } });
    return this.client;
  }

  presignUpload(input: {
    key: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: input.key,
      ContentType: input.contentType,
    });
    // By default the SDK signs only "host": the browser could then send any Content-Type (checked live:
    // a png went through a URL made for image/jpeg). Signing the header makes S3 refuse another type (403).
    return getSignedUrl(this.s3, command, {
      expiresIn: input.expiresInSeconds,
      signableHeaders: new Set(['content-type']),
    });
  }

  presignDownload(input: { key: string; expiresInSeconds: number }): Promise<string> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: input.key });
    return getSignedUrl(this.s3, command, { expiresIn: input.expiresInSeconds });
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const result = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { sizeBytes: result.ContentLength ?? 0, contentType: result.ContentType ?? null };
    } catch (err) {
      // Only "no such object" is an answer; 403 (wrong keys or policy) and network errors must surface.
      if (err instanceof NotFound) return null;
      throw err;
    }
  }

  async readHead(key: string, bytes: number): Promise<Buffer> {
    const result = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${bytes - 1}` }),
    );
    if (!result.Body) return Buffer.alloc(0);
    return Buffer.from(await result.Body.transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
