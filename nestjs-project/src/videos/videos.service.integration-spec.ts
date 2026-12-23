import { randomBytes } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { VideoNotFoundException } from '../common/exceptions/domain.exception';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { createUserWithChannel, TestOwner } from '../test/factories';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let service: VideosService;
  let storage: StorageService;
  let owner: TestOwner;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    service = moduleRef.get(VideosService);
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createUserWithChannel(dataSource);
  });

  const dto = {
    title: 'Viagem',
    file_name: 'viagem.mp4',
    content_type: 'video/mp4',
    size_bytes: 2048,
  };

  it('should persist a draft and open a real multipart upload in the storage', async () => {
    const result = await service.createDraft(owner.user.id, dto);

    const row = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ id: result.video.id });
    expect(row).toMatchObject({
      channel_id: owner.channel.id,
      status: VideoStatus.DRAFT,
      size_bytes: 2048,
      storage_key: `videos/${row.id}/original`,
    });
    expect(row.upload_id).toBeTruthy();

    // The returned URL accepts the bytes directly (no API in the path).
    const res = await fetch(result.upload.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(randomBytes(2048)),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toBeTruthy();

    await storage.abortMultipartUpload(row.storage_key, row.upload_id!);
  });

  it('should generate distinct slugs for videos of the same channel', async () => {
    const a = await service.createDraft(owner.user.id, dto);
    const b = await service.createDraft(owner.user.id, dto);

    expect(a.video.slug).not.toBe(b.video.slug);
  });

  it('should not re-sign parts of a video that belongs to another user', async () => {
    const { video } = await service.createDraft(owner.user.id, dto);
    const intruder = await createUserWithChannel(dataSource);

    await expect(
      service.presignUploadParts(intruder.user.id, video.slug, [1]),
    ).rejects.toBeInstanceOf(VideoNotFoundException);
  });
});
