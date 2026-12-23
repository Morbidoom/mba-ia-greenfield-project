/** 10 GiB — technical-decisions-phase-03-videos TD-02. */
export const MAX_VIDEO_SIZE_BYTES = 10 * 1024 * 1024 * 1024;

/** 64 MiB parts → 160 parts for 10 GiB (S3: min 5 MiB, max 10 000 parts). */
export const UPLOAD_PART_SIZE_BYTES = 64 * 1024 * 1024;

export const MAX_UPLOAD_PARTS = 10_000;

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
] as const;

export const VIDEO_SLUG_LENGTH = 11;

export const VIDEO_SLUG_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const VIDEO_SLUG_MAX_ATTEMPTS = 5;

export const VIDEO_TITLE_MAX_LENGTH = 100;

export const VIDEO_FILE_NAME_MAX_LENGTH = 255;

export const VIDEO_ROUTES = {
  stream: (slug: string): string => `/videos/${slug}/stream`,
  download: (slug: string): string => `/videos/${slug}/download`,
  thumbnail: (slug: string): string => `/videos/${slug}/thumbnail`,
} as const;
