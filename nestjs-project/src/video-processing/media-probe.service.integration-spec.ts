import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { MediaProbeService } from './media-probe.service';
import { UnprocessableMediaException } from './video-processing.errors';

const FIXTURE = join(__dirname, '..', '..', 'test', 'fixtures', 'sample.mp4');

describe('MediaProbeService (integration — real ffprobe/ffmpeg)', () => {
  const service = new MediaProbeService();
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'media-probe-'));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('should read duration, dimensions and codecs of the fixture', async () => {
    const result = await service.probe(FIXTURE);

    expect(result.durationSeconds).toBeCloseTo(2, 1);
    expect(result).toMatchObject({
      width: 320,
      height: 240,
      hasVideoStream: true,
    });
    expect(result.metadata).toMatchObject({
      video_codec: 'h264',
      audio_codec: 'aac',
      frame_rate: 25,
    });
  });

  it('should extract a JPEG frame', async () => {
    const jpeg = await service.extractFrame(FIXTURE, 0.2);

    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(jpeg.length).toBeGreaterThan(500);
  });

  it('should reject a file that is not a video', async () => {
    const fake = join(workDir, 'not-a-video.mp4');
    writeFileSync(fake, 'this is plain text, not a video container');

    await expect(service.probe(fake)).rejects.toBeInstanceOf(
      UnprocessableMediaException,
    );
  });
});
