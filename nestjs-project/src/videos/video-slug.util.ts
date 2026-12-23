import { randomInt } from 'crypto';
import { VIDEO_SLUG_ALPHABET, VIDEO_SLUG_LENGTH } from './videos.constants';

/** 11-char base62 public identifier (technical-decisions-phase-03-videos TD-06). */
export function generateVideoSlug(): string {
  let slug = '';
  for (let i = 0; i < VIDEO_SLUG_LENGTH; i++) {
    slug += VIDEO_SLUG_ALPHABET[randomInt(VIDEO_SLUG_ALPHABET.length)];
  }
  return slug;
}
