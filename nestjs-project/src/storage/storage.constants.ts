export const STORAGE_KEYS = {
  videoOriginal: (videoId: string): string => `videos/${videoId}/original`,
  videoThumbnail: (videoId: string): string =>
    `videos/${videoId}/thumbnail.jpg`,
} as const;

export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';
