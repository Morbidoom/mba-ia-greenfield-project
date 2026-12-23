import {
  parseFrameRate,
  parseProbeOutput,
  thumbnailTimestamp,
} from './media-probe.util';

const probeJson = (overrides: object = {}): string =>
  JSON.stringify({
    streams: [
      {
        codec_type: 'video',
        codec_name: 'h264',
        width: 1920,
        height: 1080,
        avg_frame_rate: '30000/1001',
      },
      { codec_type: 'audio', codec_name: 'aac' },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '125.480000',
      bit_rate: '4500000',
    },
    ...overrides,
  });

describe('parseProbeOutput', () => {
  it('should extract duration, dimensions and technical metadata', () => {
    expect(parseProbeOutput(probeJson())).toEqual({
      durationSeconds: 125.48,
      width: 1920,
      height: 1080,
      hasVideoStream: true,
      metadata: {
        format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
        bit_rate: 4500000,
        video_codec: 'h264',
        audio_codec: 'aac',
        frame_rate: 29.97,
      },
    });
  });

  it('should accept a video without audio', () => {
    const result = parseProbeOutput(
      probeJson({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'vp9',
            width: 640,
            height: 360,
            avg_frame_rate: '25/1',
          },
        ],
      }),
    );

    expect(result.metadata.audio_codec).toBeNull();
    expect(result.metadata.frame_rate).toBe(25);
  });

  it('should report no video stream for audio-only input, ignoring cover art', () => {
    const result = parseProbeOutput(
      probeJson({
        streams: [
          { codec_type: 'audio', codec_name: 'mp3' },
          {
            codec_type: 'video',
            codec_name: 'mjpeg',
            disposition: { attached_pic: 1 },
          },
        ],
      }),
    );

    expect(result.hasVideoStream).toBe(false);
    expect(result.width).toBeNull();
  });

  it('should leave duration and bit rate null when ffprobe does not report them', () => {
    const result = parseProbeOutput(
      probeJson({ format: { format_name: 'matroska,webm' } }),
    );

    expect(result.durationSeconds).toBeNull();
    expect(result.metadata.bit_rate).toBeNull();
  });
});

describe('parseFrameRate', () => {
  it.each([
    ['30000/1001', 29.97],
    ['24/1', 24],
    ['0/0', null],
    [undefined, null],
    ['abc', null],
  ])('should parse %p as %p', (input, expected) => {
    expect(parseFrameRate(input)).toBe(expected);
  });
});

describe('thumbnailTimestamp', () => {
  it('should take the frame at 10% of the duration', () => {
    expect(thumbnailTimestamp(125.48)).toBe(12.548);
  });

  it('should never go past the last frame of a very short video', () => {
    expect(thumbnailTimestamp(0.05)).toBe(0);
  });

  it('should use the first frame when the duration is unknown', () => {
    expect(thumbnailTimestamp(null)).toBe(0);
    expect(thumbnailTimestamp(0)).toBe(0);
  });
});
