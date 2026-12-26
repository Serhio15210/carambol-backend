import { StorageGateway, StoredObject } from '@/modules/storage/storage-gateway';
import { fakeJpeg, fakePng } from './images';

type UploadInput = Parameters<StorageGateway['presignUpload']>[0];

// A stand-in for S3 in the e2e tests: no network, objects live in a Map. A test plays the browser with
// putObject() between "get the upload URL" and "confirm", and can make the storage fail.
export class FakeStorageGateway implements StorageGateway {
  objects = new Map<string, StoredObject>();
  presignedUploads: UploadInput[] = [];
  bodies = new Map<string, Buffer>();
  headReads: { key: string; bytes: number }[] = [];
  deleted: string[] = [];
  failHead = false;
  failDelete = false;

  // What the browser would do with the presigned URL. Without a body: a valid 640x480 image of the type.
  putObject(key: string, sizeBytes: number, contentType: string, body?: Buffer): void {
    this.objects.set(key, { sizeBytes, contentType });
    this.bodies.set(
      key,
      body ?? (contentType === 'image/png' ? fakePng(640, 480) : fakeJpeg(640, 480)),
    );
  }

  presignUpload(input: UploadInput): Promise<string> {
    this.presignedUploads.push(input);
    return Promise.resolve(
      `https://fake-s3.test/${input.key}?op=put&expires=${input.expiresInSeconds}`,
    );
  }

  presignDownload(input: { key: string; expiresInSeconds: number }): Promise<string> {
    return Promise.resolve(
      `https://fake-s3.test/${input.key}?op=get&expires=${input.expiresInSeconds}`,
    );
  }

  head(key: string): Promise<StoredObject | null> {
    if (this.failHead) return Promise.reject(new Error('S3 is down'));
    return Promise.resolve(this.objects.get(key) ?? null);
  }

  readHead(key: string, bytes: number): Promise<Buffer> {
    this.headReads.push({ key, bytes });
    const body = this.bodies.get(key);
    if (!body) return Promise.reject(new Error('NoSuchKey'));
    return Promise.resolve(body.subarray(0, bytes));
  }

  delete(key: string): Promise<void> {
    if (this.failDelete) return Promise.reject(new Error('S3 is down'));
    this.objects.delete(key);
    this.bodies.delete(key);
    this.deleted.push(key);
    return Promise.resolve();
  }

  reset(): void {
    this.objects.clear();
    this.bodies.clear();
    this.headReads = [];
    this.presignedUploads = [];
    this.deleted = [];
    this.failHead = false;
    this.failDelete = false;
  }
}
