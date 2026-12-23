import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';

export const VIDEO_PROCESS_JOB = 'video.process';

/** Retry policy for `video.process` (technical-decisions-phase-03-videos TD-08). */
export const VIDEO_PROCESS_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: 1000,
  removeOnFail: 5000,
} as const satisfies JobsOptions;

/** Deterministic id: enqueuing the same video twice keeps a single job. BullMQ rejects ':' in custom ids. */
export const videoProcessJobId = (videoId: string): string =>
  `video-process-${videoId}`;

export const PROCESSING_ERROR_MAX_LENGTH = 1000;
