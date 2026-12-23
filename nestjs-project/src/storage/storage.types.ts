export type PresignAudience = 'public' | 'internal';

export interface PresignedPart {
  part_number: number;
  url: string;
}

export interface UploadedPart {
  partNumber: number;
  etag: string;
}

export interface PresignGetOptions {
  /** `public` signs with the host-reachable endpoint (clients); `internal` with the Docker endpoint (worker). */
  audience: PresignAudience;
  /** Full `Content-Disposition` value the storage must answer with. */
  contentDisposition?: string;
  contentType?: string;
}
