import { randomBytes, randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as argon2 from 'argon2';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { StorageService } from '../src/storage/storage.service';
import { STORAGE_KEYS } from '../src/storage/storage.constants';
import { createUserWithChannel, TestOwner } from '../src/test/factories';
import {
  VIDEO_PROCESSING_QUEUE,
  videoProcessJobId,
} from '../src/video-processing/video-processing.constants';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { MAX_VIDEO_SIZE_BYTES } from '../src/videos/videos.constants';
import { WorkerModule } from '../src/worker.module';

const PASSWORD = 'password123';
const FIXTURE = readFileSync(join(__dirname, 'fixtures', 'sample.mp4'));

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let storage: StorageService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = moduleFixture.get(StorageService);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  /** Creates a confirmed user and logs in through the real HTTP endpoint. */
  async function loginAsNewUser(): Promise<string> {
    return (await loginAsNewOwner()).token;
  }

  async function loginAsNewOwner(): Promise<TestOwner & { token: string }> {
    const owner = await createUserWithChannel(
      dataSource,
      await argon2.hash(PASSWORD),
    );
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: owner.user.email, password: PASSWORD })
      .expect(200);
    return { ...owner, token: res.body.access_token as string };
  }

  /** Stores the fixture as an already processed video (bypasses upload + worker). */
  async function seedVideo(
    owner: TestOwner,
    status: VideoStatus,
  ): Promise<Video> {
    const id = randomUUID();
    const storageKey = STORAGE_KEYS.videoOriginal(id);
    const thumbnailKey = STORAGE_KEYS.videoThumbnail(id);
    await storage.putObject(storageKey, FIXTURE, 'video/mp4');
    await storage.putObject(
      thumbnailKey,
      Buffer.from([0xff, 0xd8, 0xff]),
      'image/jpeg',
    );
    return dataSource.getRepository(Video).save({
      id,
      channel_id: owner.channel.id,
      slug: id.replace(/-/g, '').slice(0, 11),
      title: 'Seeded',
      status,
      original_file_name: 'férias.mp4',
      mime_type: 'video/mp4',
      size_bytes: FIXTURE.length,
      storage_key: storageKey,
      upload_id: null,
      thumbnail_key: status === VideoStatus.READY ? thumbnailKey : null,
    });
  }

  function startUpload(token: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  }

  /** PUTs `bytes` to the single presigned part URL and returns its ETag. */
  async function uploadSinglePart(url: string, bytes: Buffer): Promise<string> {
    const res = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(bytes),
    });
    expect(res.status).toBe(200);
    return res.headers.get('etag')!;
  }

  function completeUpload(
    token: string,
    slug: string,
    parts: { part_number: number; etag: string }[],
  ) {
    return request(app.getHttpServer())
      .post(`/videos/${slug}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts });
  }

  const validBody = (sizeBytes = 4096) => ({
    title: 'Meu vídeo',
    file_name: 'meu-video.mp4',
    content_type: 'video/mp4',
    size_bytes: sizeBytes,
  });

  describe('POST /videos', () => {
    it('should pre-register a draft and return presigned part URLs', async () => {
      const token = await loginAsNewUser();

      const res = await startUpload(token, validBody()).expect(201);

      expect(res.body.video).toMatchObject({
        status: VideoStatus.DRAFT,
        title: 'Meu vídeo',
        size_bytes: 4096,
        stream_url: null,
      });
      expect(res.body.video.slug).toMatch(/^[0-9A-Za-z]{11}$/);
      expect(res.body.upload.part_count).toBe(1);
      expect(res.body.upload.parts).toHaveLength(1);

      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: res.body.video.id });
      expect(row.status).toBe(VideoStatus.DRAFT);
    });

    it('should return 160 part URLs for a 10 GiB declaration', async () => {
      const token = await loginAsNewUser();

      const res = await startUpload(
        token,
        validBody(MAX_VIDEO_SIZE_BYTES),
      ).expect(201);

      expect(res.body.upload.part_count).toBe(160);
      expect(res.body.upload.parts).toHaveLength(160);
    });

    it('should reject a file larger than 10 GiB', async () => {
      const token = await loginAsNewUser();

      const res = await startUpload(
        token,
        validBody(MAX_VIDEO_SIZE_BYTES + 1),
      ).expect(400);

      expect(res.body.error).toBe('VALIDATION_ERROR');
    });

    it('should reject a content type that is not a supported video', async () => {
      const token = await loginAsNewUser();

      const res = await startUpload(token, {
        ...validBody(),
        content_type: 'application/pdf',
      }).expect(400);

      expect(res.body.error).toBe('VALIDATION_ERROR');
    });

    it('should require authentication', async () => {
      await request(app.getHttpServer())
        .post('/videos')
        .send(validBody())
        .expect(401);
    });
  });

  describe('POST /videos/:slug/upload/parts', () => {
    it('should issue new URLs for parts of the caller video', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.body.video.slug}/upload/parts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ part_numbers: [1] })
        .expect(200);

      expect(res.body.parts).toEqual([
        { part_number: 1, url: expect.any(String) },
      ]);

      // The new URL works for the upload itself.
      const put = await fetch(res.body.parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(randomBytes(4096)),
      });
      expect(put.status).toBe(200);
    });

    it('should answer 404 for a video of another user', async () => {
      const ownerToken = await loginAsNewUser();
      const created = await startUpload(ownerToken, validBody()).expect(201);
      const intruderToken = await loginAsNewUser();

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.body.video.slug}/upload/parts`)
        .set('Authorization', `Bearer ${intruderToken}`)
        .send({ part_numbers: [1] })
        .expect(404);

      expect(res.body.error).toBe('VIDEO_NOT_FOUND');
    });

    it('should answer 400 for a part number out of range', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);

      const res = await request(app.getHttpServer())
        .post(`/videos/${created.body.video.slug}/upload/parts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ part_numbers: [2] })
        .expect(400);

      expect(res.body.error).toBe('INVALID_UPLOAD_PARTS');
    });
  });

  describe('POST /videos/:slug/upload/complete', () => {
    it('should complete the upload, answer 202 processing and enqueue the job', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);
      const etag = await uploadSinglePart(
        created.body.upload.parts[0].url,
        randomBytes(4096),
      );

      const res = await completeUpload(token, created.body.video.slug, [
        { part_number: 1, etag },
      ]).expect(202);

      expect(res.body.status).toBe(VideoStatus.PROCESSING);
      const job = await queue.getJob(videoProcessJobId(created.body.video.id));
      expect(job?.data).toEqual({ videoId: created.body.video.id });
    });

    it('should answer 409 when the upload was already completed', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);
      const etag = await uploadSinglePart(
        created.body.upload.parts[0].url,
        randomBytes(4096),
      );
      await completeUpload(token, created.body.video.slug, [
        { part_number: 1, etag },
      ]).expect(202);

      const res = await completeUpload(token, created.body.video.slug, [
        { part_number: 1, etag },
      ]).expect(409);

      expect(res.body.error).toBe('VIDEO_UPLOAD_NOT_PENDING');
    });

    it('should answer 400 INVALID_UPLOAD_PARTS for a wrong ETag', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);
      await uploadSinglePart(
        created.body.upload.parts[0].url,
        randomBytes(4096),
      );

      const res = await completeUpload(token, created.body.video.slug, [
        { part_number: 1, etag: '"00000000000000000000000000000000"' },
      ]).expect(400);

      expect(res.body.error).toBe('INVALID_UPLOAD_PARTS');
    });

    it('should answer 422 and mark the video failed when the size differs', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody(4096)).expect(201);
      const etag = await uploadSinglePart(
        created.body.upload.parts[0].url,
        randomBytes(1000),
      );

      const res = await completeUpload(token, created.body.video.slug, [
        { part_number: 1, etag },
      ]).expect(422);

      expect(res.body.error).toBe('UPLOAD_SIZE_MISMATCH');
      const row = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ id: created.body.video.id });
      expect(row.status).toBe(VideoStatus.FAILED);
    });

    it('should answer 400 VALIDATION_ERROR without parts', async () => {
      const token = await loginAsNewUser();
      const created = await startUpload(token, validBody()).expect(201);

      const res = await completeUpload(
        token,
        created.body.video.slug,
        [],
      ).expect(400);

      expect(res.body.error).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /videos/:slug', () => {
    it('should show a ready video to an anonymous visitor', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.READY);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .expect(200);

      expect(res.body).toMatchObject({
        slug: video.slug,
        status: VideoStatus.READY,
        stream_url: `/videos/${video.slug}/stream`,
        download_url: `/videos/${video.slug}/download`,
        thumbnail_url: `/videos/${video.slug}/thumbnail`,
      });
    });

    it('should hide a processing video from anonymous visitors and other users', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.PROCESSING);
      const otherToken = await loginAsNewUser();

      await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .expect(404);
      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .set('Authorization', `Bearer ${otherToken}`)
        .expect(404);
      expect(res.body.error).toBe('VIDEO_NOT_FOUND');
    });

    it('should show a processing video to its owner', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.PROCESSING);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .set('Authorization', `Bearer ${owner.token}`)
        .expect(200);

      expect(res.body.status).toBe(VideoStatus.PROCESSING);
      expect(res.body.stream_url).toBeNull();
    });

    it('should ignore an invalid token on the public route', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.READY);

      await request(app.getHttpServer())
        .get(`/videos/${video.slug}`)
        .set('Authorization', 'Bearer not-a-jwt')
        .expect(200);
    });
  });

  describe('GET /videos/:slug/stream, /download, /thumbnail', () => {
    it('should redirect the stream to the storage, which answers 206 for a range', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.READY);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}/stream`)
        .expect(302);
      const media = await fetch(res.headers.location, {
        headers: { Range: 'bytes=0-1023' },
      });

      expect(media.status).toBe(206);
      expect(media.headers.get('content-range')).toBe(
        `bytes 0-1023/${FIXTURE.length}`,
      );
      expect(media.headers.get('content-type')).toBe('video/mp4');
      const chunk = Buffer.from(await media.arrayBuffer());
      expect(chunk.equals(FIXTURE.subarray(0, 1024))).toBe(true);
    });

    it('should redirect the download with an attachment disposition and the original name', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.READY);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}/download`)
        .expect(302);
      const file = await fetch(res.headers.location);

      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toBe(
        `attachment; filename="f_rias.mp4"; filename*=UTF-8''f%C3%A9rias.mp4`,
      );
      expect(Buffer.from(await file.arrayBuffer()).length).toBe(FIXTURE.length);
    });

    it('should redirect the thumbnail to a JPEG', async () => {
      const owner = await loginAsNewOwner();
      const video = await seedVideo(owner, VideoStatus.READY);

      const res = await request(app.getHttpServer())
        .get(`/videos/${video.slug}/thumbnail`)
        .expect(302);
      const image = await fetch(res.headers.location);

      expect(image.status).toBe(200);
      expect(image.headers.get('content-type')).toBe('image/jpeg');
    });

    it.each(['stream', 'download', 'thumbnail'])(
      'should answer 404 on /%s for a video that is not ready, even for the owner',
      async (asset) => {
        const owner = await loginAsNewOwner();
        const video = await seedVideo(owner, VideoStatus.PROCESSING);

        const res = await request(app.getHttpServer())
          .get(`/videos/${video.slug}/${asset}`)
          .set('Authorization', `Bearer ${owner.token}`)
          .expect(404);
        expect(res.body.error).toBe('VIDEO_NOT_FOUND');
      },
    );
  });

  describe('full flow with the real worker (MinIO + Redis + FFmpeg)', () => {
    let worker: TestingModule;

    beforeAll(async () => {
      // Same module the `video-worker` container boots; it consumes the
      // test-prefixed queue, so the Compose worker never sees these jobs.
      worker = await Test.createTestingModule({
        imports: [WorkerModule],
      }).compile();
      await worker.init();
    });

    afterAll(async () => {
      await worker.close();
    });

    async function waitForStatus(
      slug: string,
      token: string,
      expected: VideoStatus[],
    ): Promise<Record<string, any>> {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const res = await request(app.getHttpServer())
          .get(`/videos/${slug}`)
          .set('Authorization', `Bearer ${token}`)
          .expect(200);
        if (expected.includes(res.body.status)) return res.body;
        if (Date.now() > deadline) {
          throw new Error(`Video ${slug} still ${res.body.status} after 30s`);
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }

    it('should upload directly to the storage, process in the worker and stream the result', async () => {
      const owner = await loginAsNewOwner();

      // 1. Pre-registration as draft + presigned part URL.
      const created = await startUpload(owner.token, {
        title: 'Fluxo completo',
        file_name: 'sample.mp4',
        content_type: 'video/mp4',
        size_bytes: FIXTURE.length,
      }).expect(201);
      const { slug } = created.body.video;

      // 2. The client sends the bytes straight to the storage.
      const etag = await uploadSinglePart(
        created.body.upload.parts[0].url,
        FIXTURE,
      );

      // 3. Completion queues the processing job.
      await completeUpload(owner.token, slug, [
        { part_number: 1, etag },
      ]).expect(202);

      // 4. The worker extracts metadata and the thumbnail.
      const ready = await waitForStatus(slug, owner.token, [
        VideoStatus.READY,
        VideoStatus.FAILED,
      ]);
      expect(ready.status).toBe(VideoStatus.READY);
      expect(ready.duration_seconds).toBeCloseTo(2, 1);
      expect(ready).toMatchObject({ width: 320, height: 240 });
      expect(ready.metadata).toMatchObject({
        video_codec: 'h264',
        audio_codec: 'aac',
      });

      // 5. Anyone can now stream (range → 206), download and see the thumbnail.
      const stream = await request(app.getHttpServer())
        .get(`/videos/${slug}/stream`)
        .expect(302);
      const partial = await fetch(stream.headers.location, {
        headers: { Range: 'bytes=0-99' },
      });
      expect(partial.status).toBe(206);

      const download = await request(app.getHttpServer())
        .get(`/videos/${slug}/download`)
        .expect(302);
      const file = await fetch(download.headers.location);
      expect(Buffer.from(await file.arrayBuffer()).equals(FIXTURE)).toBe(true);

      const thumbnail = await request(app.getHttpServer())
        .get(`/videos/${slug}/thumbnail`)
        .expect(302);
      const jpeg = Buffer.from(
        await (await fetch(thumbnail.headers.location)).arrayBuffer(),
      );
      expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
    });

    it('should mark the video failed, without retries, when the file is not a video', async () => {
      const owner = await loginAsNewOwner();
      const notAVideo = Buffer.from('this is not a video file at all');
      const created = await startUpload(owner.token, {
        title: 'Arquivo inválido',
        file_name: 'fake.mp4',
        content_type: 'video/mp4',
        size_bytes: notAVideo.length,
      }).expect(201);
      const { slug, id } = created.body.video;
      const etag = await uploadSinglePart(
        created.body.upload.parts[0].url,
        notAVideo,
      );

      await completeUpload(owner.token, slug, [
        { part_number: 1, etag },
      ]).expect(202);
      const failed = await waitForStatus(slug, owner.token, [
        VideoStatus.FAILED,
        VideoStatus.READY,
      ]);

      expect(failed.status).toBe(VideoStatus.FAILED);
      expect(failed.processing_error).toEqual(expect.any(String));
      const job = await queue.getJob(videoProcessJobId(id));
      expect(job?.attemptsMade).toBe(1); // UnrecoverableError: no retries
      await request(app.getHttpServer())
        .get(`/videos/${slug}/stream`)
        .expect(404);
    });
  });
});
