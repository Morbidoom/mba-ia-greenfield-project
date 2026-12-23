import { randomUUID } from 'crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TEN_GIB = 10 * 1024 * 1024 * 1024;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save({
      email: `owner-${randomUUID()}@example.com`,
      password: 'hash',
    });
    channel = await dataSource.getRepository(Channel).save({
      name: 'owner',
      nickname: `owner_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
  });

  function buildVideo(overrides: Partial<Video> = {}): Partial<Video> {
    const id = randomUUID();
    return {
      id,
      channel_id: channel.id,
      slug: randomUUID().replace(/-/g, '').slice(0, 11),
      title: 'Meu vídeo',
      original_file_name: 'meu-video.mp4',
      mime_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${id}/original`,
      upload_id: 'upload-id',
      ...overrides,
    };
  }

  it('should default status to draft and leave processing fields null', async () => {
    const saved = await videoRepository.save(buildVideo());
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.duration_seconds).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.metadata).toBeNull();
    expect(found.processed_at).toBeNull();
    expect(found.created_at).toBeInstanceOf(Date);
  });

  it('should reject two videos with the same slug', async () => {
    await videoRepository.save(buildVideo({ slug: 'AAAAAAAAAAA' }));

    await expect(
      videoRepository.insert(buildVideo({ slug: 'AAAAAAAAAAA' })),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });

  it('should return size_bytes as a number for a 10 GiB file', async () => {
    const saved = await videoRepository.save(
      buildVideo({ size_bytes: TEN_GIB }),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.size_bytes).toBe(TEN_GIB);
    expect(typeof found.size_bytes).toBe('number');
  });

  it('should reject a status outside the enum', async () => {
    await expect(
      dataSource.query(
        `INSERT INTO videos (id, channel_id, slug, title, status, original_file_name, mime_type, size_bytes, storage_key)
         VALUES ($1, $2, 'BBBBBBBBBBB', 't', 'published', 'f.mp4', 'video/mp4', 1, 'k')`,
        [randomUUID(), channel.id],
      ),
    ).rejects.toBeInstanceOf(QueryFailedError);
  });

  it('should persist metadata as JSON', async () => {
    const metadata = {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      bit_rate: 1_000_000,
      video_codec: 'h264',
      audio_codec: 'aac',
      frame_rate: 29.97,
    };
    const saved = await videoRepository.save(buildVideo({ metadata }));
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.metadata).toEqual(metadata);
  });

  it('should delete the videos of a channel when the channel is deleted', async () => {
    const saved = await videoRepository.save(buildVideo());
    await dataSource.getRepository(Channel).delete(channel.id);

    await expect(
      videoRepository.findOneBy({ id: saved.id }),
    ).resolves.toBeNull();
  });
});
