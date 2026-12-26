import { Module } from '@nestjs/common';
import { STORAGE_GATEWAY } from './storage-gateway';
import { S3StorageGateway } from './s3-storage-gateway';

// Only the door to the file storage, like PaymentsModule for Stripe. What a file MEANS (a photo of a
// table, of a club) stays in the module that owns it.
@Module({
  providers: [{ provide: STORAGE_GATEWAY, useClass: S3StorageGateway }],
  exports: [STORAGE_GATEWAY],
})
export class StorageModule {}
