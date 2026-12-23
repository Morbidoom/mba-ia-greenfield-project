import { randomBytes, randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { STORAGE_KEYS } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIN_PART_SIZE = 5 * 1024 * 1024; // S3 minimum for every part but the last

async function putPart(url: string, body: Buffer): Promise<string> {
  const res = await fetch(url, { method: 'PUT', body: new Uint8Array(body) });
  expect(res.status).toBe(200);
  const etag = res.headers.get('etag');
  expect(etag).toBeTruthy();
  return etag!;
}

describe('StorageService (integration)', () => {
  let moduleRef: TestingModule;
  let storage: StorageService;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await moduleRef.init(); // runs onModuleInit → ensureBucket
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    for (const key of createdKeys) {
      await storage.deleteObject(key);
    }
    await moduleRef.close();
  });

  function newKey(): string {
    const key = STORAGE_KEYS.videoOriginal(randomUUID());
    createdKeys.push(key);
    return key;
  }

  it('should create the bucket on init and be idempotent on a second call', async () => {
    await expect(storage.ensureBucket()).resolves.toBeUndefined();
  });

  it('should complete a two-part upload made through presigned URLs', async () => {
    const key = newKey();
    const first = randomBytes(MIN_PART_SIZE);
    const second = randomBytes(1024);
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    const urls = await storage.presignUploadParts(key, uploadId, [1, 2]);
    expect(urls.map((u) => u.part_number)).toEqual([1, 2]);
    const etag1 = await putPart(urls[0].url, first);
    const etag2 = await putPart(urls[1].url, second);

    // Parts deliberately out of order: the service must sort them.
    await storage.completeMultipartUpload(key, uploadId, [
      { partNumber: 2, etag: etag2 },
      { partNumber: 1, etag: etag1 },
    ]);

    await expect(storage.getObjectSize(key)).resolves.toBe(
      first.length + second.length,
    );
  });

  it('should reject a completion with an unknown ETag', async () => {
    const key = newKey();
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    const [part] = await storage.presignUploadParts(key, uploadId, [1]);
    await putPart(part.url, randomBytes(128));

    await expect(
      storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: '"00000000000000000000000000000000"' },
      ]),
    ).rejects.toMatchObject({ name: 'InvalidPart' });
    await storage.abortMultipartUpload(key, uploadId);
  });

  it('should serve byte ranges (206) through a presigned GET URL', async () => {
    const key = newKey();
    const body = randomBytes(4096);
    await storage.putObject(key, body, 'video/mp4');

    const url = await storage.presignGetObject(key, { audience: 'public' });
    const res = await fetch(url, { headers: { Range: 'bytes=0-99' } });

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 0-99/4096');
    const chunk = Buffer.from(await res.arrayBuffer());
    expect(chunk.equals(body.subarray(0, 100))).toBe(true);
  });

  it('should answer with the requested Content-Disposition and type', async () => {
    const key = newKey();
    await storage.putObject(key, randomBytes(16), 'application/octet-stream');

    const url = await storage.presignGetObject(key, {
      audience: 'internal',
      contentDisposition: 'attachment; filename="meu-video.mp4"',
      contentType: 'video/mp4',
    });
    const res = await fetch(url);

    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="meu-video.mp4"',
    );
    expect(res.headers.get('content-type')).toBe('video/mp4');
  });

  it('should delete an object', async () => {
    const key = STORAGE_KEYS.videoThumbnail(randomUUID());
    await storage.putObject(key, randomBytes(8), 'image/jpeg');
    await storage.deleteObject(key);

    await expect(storage.getObjectSize(key)).rejects.toMatchObject({
      name: 'NotFound',
    });
  });
});
