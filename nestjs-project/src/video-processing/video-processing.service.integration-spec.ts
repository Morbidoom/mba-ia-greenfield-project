import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { STORAGE_KEYS } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { createUserWithChannel, TestOwner } from '../test/factories';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { MediaProbeService } from './media-probe.service';
import { UnprocessableMediaException } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const FIXTURE = readFileSync(
  join(__dirname, '..', '..', 'test', 'fixtures', 'sample.mp4'),
);

describe('VideoProcessingService (integration — real MinIO, PostgreSQL, FFmpeg)', () => {
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let service: VideoProcessingService;
  let owner: TestOwner;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [MediaProbeService, VideoProcessingService],
    }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = moduleRef.get(StorageService);
    service = moduleRef.get(VideoProcessingService);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await moduleRef.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    owner = await createUserWithChannel(dataSource);
  });

  async function storedVideo(body: Buffer): Promise<Video> {
    const id = randomUUID();
    const key = STORAGE_KEYS.videoOriginal(id);
    await storage.putObject(key, body, 'video/mp4');
    return videos.save({
      id,
      channel_id: owner.channel.id,
      slug: id.replace(/-/g, '').slice(0, 11),
      title: 'Fixture',
      status: VideoStatus.PROCESSING,
      original_file_name: 'sample.mp4',
      mime_type: 'video/mp4',
      size_bytes: body.length,
      storage_key: key,
      upload_id: null,
    });
  }

  it('should extract metadata and a thumbnail from the stored object and mark it ready', async () => {
    const video = await storedVideo(FIXTURE);

    await service.process(video.id);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.READY);
    expect(row.duration_seconds).toBeCloseTo(2, 1);
    expect(row).toMatchObject({ width: 320, height: 240 });
    expect(row.metadata).toMatchObject({
      video_codec: 'h264',
      audio_codec: 'aac',
    });
    expect(row.thumbnail_key).toBe(STORAGE_KEYS.videoThumbnail(video.id));
    expect(row.processed_at).toBeInstanceOf(Date);
    await expect(
      storage.getObjectSize(row.thumbnail_key!),
    ).resolves.toBeGreaterThan(0);

    await storage.deleteObject(row.storage_key);
    await storage.deleteObject(row.thumbnail_key!);
  });

  it('should not touch a video that is not processing', async () => {
    const video = await storedVideo(FIXTURE);
    await videos.update(video.id, { status: VideoStatus.READY });

    await service.process(video.id);

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.thumbnail_key).toBeNull();
    await storage.deleteObject(row.storage_key);
  });

  it('should raise UnprocessableMediaException for an object that is not a video', async () => {
    const video = await storedVideo(Buffer.from('definitely not a video'));

    await expect(service.process(video.id)).rejects.toBeInstanceOf(
      UnprocessableMediaException,
    );
    await service.markFailed(video.id, 'The file has no video stream');

    const row = await videos.findOneByOrFail({ id: video.id });
    expect(row.status).toBe(VideoStatus.FAILED);
    expect(row.processing_error).toBe('The file has no video stream');
    await storage.deleteObject(row.storage_key);
  });
});
