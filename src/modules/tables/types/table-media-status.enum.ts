// pending: the upload URL was issued, the file is not confirmed yet; ready: confirmed and shown to clients;
// deleting: hidden from clients, the file in S3 still has to go (the cleanup job retries it).
export enum TableMediaStatus {
  PENDING = 'pending',
  READY = 'ready',
  DELETING = 'deleting',
}
