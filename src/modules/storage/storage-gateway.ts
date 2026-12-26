// The only thing the rest of the code knows about the file storage. S3 hides behind this small
// interface: the tests plug in a fake one, and an S3-compatible store (Cloudflare R2, IBM COS...) is
// a different endpoint for the same SDK, not a rewrite.
export const STORAGE_GATEWAY = Symbol('STORAGE_GATEWAY');

// What the storage says about an object: the browser's word is not proof that the file is there.
export type StoredObject = {
  sizeBytes: number;
  contentType: string | null;
};

export interface StorageGateway {
  // A URL the browser PUTs the file to, without our keys. It works for this one key, until it expires.
  // The Content-Type is part of the signature: the browser must send exactly it, or S3 refuses (403).
  presignUpload(input: {
    key: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<string>;

  // A URL to read a private object (the bucket is closed to the public).
  presignDownload(input: { key: string; expiresInSeconds: number }): Promise<string>;

  // null = there is no object with this key (S3 answers 404; it needs s3:ListBucket to say so).
  head(key: string): Promise<StoredObject | null>;

  // The first "bytes" bytes of an object (an HTTP Range request): enough to read a file header without
  // downloading the whole file. Shorter files come back whole.
  readHead(key: string, bytes: number): Promise<Buffer>;

  // Deleting a key that is not there is not an error in S3: retrying a delete is safe.
  delete(key: string): Promise<void>;
}
