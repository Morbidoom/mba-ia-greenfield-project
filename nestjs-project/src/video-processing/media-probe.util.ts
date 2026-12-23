import type { VideoMetadata } from '../videos/entities/video.entity';

export interface ProbeResult {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  hasVideoStream: boolean;
  metadata: VideoMetadata;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; bit_rate?: string };
}

/** Fraction of the duration where the thumbnail frame is taken (TD-05). */
export const THUMBNAIL_POSITION_RATIO = 0.1;

const LAST_FRAME_MARGIN_SECONDS = 0.1;

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** ffprobe frame rates are fractions such as "30000/1001"; "0/0" means unknown. */
export function parseFrameRate(value: string | undefined): number | null {
  if (!value) return null;
  const [num, den] = value.split('/').map(Number);
  if (
    !Number.isFinite(num) ||
    !Number.isFinite(den) ||
    den === 0 ||
    num === 0
  ) {
    return null;
  }
  return Math.round((num / den) * 1000) / 1000;
}

/** Turns `ffprobe -print_format json -show_format -show_streams` output into what we persist. */
export function parseProbeOutput(raw: string): ProbeResult {
  const parsed = JSON.parse(raw) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  // Cover art in audio files shows up as a video stream flagged attached_pic.
  const video = streams.find(
    (s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1,
  );
  const audio = streams.find((s) => s.codec_type === 'audio');

  return {
    durationSeconds: toNumber(parsed.format?.duration),
    width: video?.width ?? null,
    height: video?.height ?? null,
    hasVideoStream: video !== undefined,
    metadata: {
      format_name: parsed.format?.format_name ?? null,
      bit_rate: toNumber(parsed.format?.bit_rate),
      video_codec: video?.codec_name ?? null,
      audio_codec: audio?.codec_name ?? null,
      frame_rate: parseFrameRate(video?.avg_frame_rate ?? video?.r_frame_rate),
    },
  };
}

/** Second where the thumbnail is extracted: 10% in, never past the last frame. */
export function thumbnailTimestamp(durationSeconds: number | null): number {
  if (!durationSeconds || durationSeconds <= 0) return 0;
  const at = durationSeconds * THUMBNAIL_POSITION_RATIO;
  const latest = Math.max(0, durationSeconds - LAST_FRAME_MARGIN_SECONDS);
  return Math.round(Math.min(at, latest) * 1000) / 1000;
}
