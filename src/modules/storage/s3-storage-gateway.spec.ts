import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NotFound, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { S3StorageGateway } from './s3-storage-gateway';

const configured = {
  storage: {
    region: 'eu-north-1',
    bucket: 'test-bucket',
    accessKeyId: 'AKIAABCDEFGHIJKLMNOP',
    secretAccessKey: 'secret',
  },
};

describe('S3StorageGateway', () => {
  afterEach(() => jest.restoreAllMocks());

  it('answers 503 when the AWS settings are empty (the app still starts without them)', async () => {
    const gateway = new S3StorageGateway(new ConfigService({ storage: {} }));
    await expect(gateway.head('k')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('head: size and type of an existing object', async () => {
    jest
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({ ContentLength: 5, ContentType: 'image/jpeg' } as never);
    const gateway = new S3StorageGateway(new ConfigService(configured));
    await expect(gateway.head('k')).resolves.toEqual({ sizeBytes: 5, contentType: 'image/jpeg' });
  });

  it('head: null when S3 says there is no such object', async () => {
    jest
      .spyOn(S3Client.prototype, 'send')
      .mockRejectedValue(new NotFound({ message: 'NotFound', $metadata: {} }) as never);
    const gateway = new S3StorageGateway(new ConfigService(configured));
    await expect(gateway.head('k')).resolves.toBeNull();
  });

  it('head: any other error (403 from a broken policy) is NOT turned into "no file"', async () => {
    const denied = new S3ServiceException({
      name: 'Forbidden',
      $fault: 'client',
      message: 'Forbidden',
      $metadata: { httpStatusCode: 403 },
    });
    jest.spyOn(S3Client.prototype, 'send').mockRejectedValue(denied as never);
    const gateway = new S3StorageGateway(new ConfigService(configured));
    await expect(gateway.head('k')).rejects.toBe(denied);
  });

  it('readHead: asks S3 for the first bytes only (a Range request) and returns them as a Buffer', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({
      Body: { transformToByteArray: () => Promise.resolve(new Uint8Array([1, 2, 3])) },
    } as never);

    const gateway = new S3StorageGateway(new ConfigService(configured));
    await expect(gateway.readHead('tables/t/a.jpg', 1024)).resolves.toEqual(Buffer.from([1, 2, 3]));

    const input = send.mock.calls[0][0].input;
    expect(input).toMatchObject({ Key: 'tables/t/a.jpg', Range: 'bytes=0-1023' });
  });
});
