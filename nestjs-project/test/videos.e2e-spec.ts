import { randomBytes } from 'crypto';
import * as argon2 from 'argon2';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { createUserWithChannel } from '../src/test/factories';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { MAX_VIDEO_SIZE_BYTES } from '../src/videos/videos.constants';

const PASSWORD = 'password123';

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let throttlerStorage: ThrottlerStorageService;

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
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  /** Creates a confirmed user and logs in through the real HTTP endpoint. */
  async function loginAsNewUser(): Promise<string> {
    const { user } = await createUserWithChannel(
      dataSource,
      await argon2.hash(PASSWORD),
    );
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email: user.email, password: PASSWORD })
      .expect(200);
    return res.body.access_token as string;
  }

  function startUpload(token: string, body: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body);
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
});
