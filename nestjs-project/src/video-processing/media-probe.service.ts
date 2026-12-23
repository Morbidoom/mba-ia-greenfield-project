import { execFile } from 'child_process';
import { promisify } from 'util';
import { Injectable } from '@nestjs/common';
import { parseProbeOutput, ProbeResult } from './media-probe.util';
import { UnprocessableMediaException } from './video-processing.errors';

const execFileAsync = promisify(execFile);

/** ffprobe only reads the container index over HTTP range requests. */
const PROBE_TIMEOUT_MS = 2 * 60 * 1000;
const FRAME_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 20 * 1024 * 1024;
export const THUMBNAIL_MAX_WIDTH = 1280;

/**
 * Thin adapter over the ffprobe/ffmpeg binaries (technical-decisions-phase-03-videos
 * TD-05). `input` is a local path or an http(s) URL (presigned GET), so a
 * 10 GiB file is never copied to the worker disk. Arguments are passed as an
 * array — no shell is involved.
 */
@Injectable()
export class MediaProbeService {
  async probe(input: string): Promise<ProbeResult> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          input,
        ],
        { timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_JSON_BYTES },
      ));
    } catch (err) {
      throw new UnprocessableMediaException(
        `ffprobe could not read the file: ${this.describe(err)}`,
      );
    }

    const result = parseProbeOutput(stdout);
    if (!result.hasVideoStream) {
      throw new UnprocessableMediaException('The file has no video stream');
    }
    return result;
  }

  /** Extracts one frame at `atSeconds` as a JPEG, at most 1280 px wide. */
  async extractFrame(input: string, atSeconds: number): Promise<Buffer> {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        atSeconds.toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale=w='min(${THUMBNAIL_MAX_WIDTH},iw)':h=-2`,
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: FRAME_TIMEOUT_MS,
        maxBuffer: MAX_THUMBNAIL_BYTES,
      },
    );
    if (stdout.length === 0) {
      throw new Error(`ffmpeg produced no frame at ${atSeconds}s`);
    }
    return stdout;
  }

  private describe(err: unknown): string {
    const stderr = (err as { stderr?: string | Buffer }).stderr;
    const text = stderr ? stderr.toString().trim() : String(err);
    return text.split('\n').slice(-1)[0] ?? text;
  }
}
