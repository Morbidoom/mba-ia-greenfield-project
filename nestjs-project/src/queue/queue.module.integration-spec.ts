import { randomUUID } from 'crypto';
import { ConfigModule } from '@nestjs/config';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESS_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
  videoProcessJobId,
} from '../video-processing/video-processing.constants';
import type { VideoProcessJobData } from '../video-processing/video-processing.types';
import { QueueModule } from './queue.module';

describe('QueueModule (integration)', () => {
  let moduleRef: TestingModule;
  let queue: Queue<VideoProcessJobData>;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
      ],
    }).compile();
    queue = moduleRef.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await moduleRef.close();
  });

  it('should use the configured key prefix (isolated test namespace)', () => {
    expect(queue.opts.prefix).toBe('streamtube-test');
  });

  it('should store a job with the deterministic id and its payload', async () => {
    const videoId = randomUUID();
    const jobId = videoProcessJobId(videoId);

    await queue.add(
      VIDEO_PROCESS_JOB,
      { videoId },
      {
        ...VIDEO_PROCESS_JOB_OPTIONS,
        jobId,
      },
    );
    const job = await queue.getJob(jobId);

    expect(job?.name).toBe(VIDEO_PROCESS_JOB);
    expect(job?.data).toEqual({ videoId });
    expect(job?.opts.attempts).toBe(3);
    expect(job?.opts.backoff).toEqual({ type: 'exponential', delay: 5000 });
  });

  it('should keep a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();
    const jobId = videoProcessJobId(videoId);

    await queue.add(VIDEO_PROCESS_JOB, { videoId }, { jobId });
    await queue.add(VIDEO_PROCESS_JOB, { videoId }, { jobId });
    const waiting = await queue.getJobs(['waiting', 'delayed', 'prioritized']);

    expect(waiting.filter((j) => j.id === jobId)).toHaveLength(1);
  });
});
