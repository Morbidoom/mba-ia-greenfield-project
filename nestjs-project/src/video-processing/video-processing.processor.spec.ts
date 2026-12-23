import { Job, UnrecoverableError } from 'bullmq';
import { UnprocessableMediaException } from './video-processing.errors';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';
import type { VideoProcessJobData } from './video-processing.types';

function makeJob(attemptsMade: number, attempts = 3): Job<VideoProcessJobData> {
  return {
    data: { videoId: 'v1' },
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<VideoProcessJobData>;
}

describe('VideoProcessingProcessor', () => {
  let processor: VideoProcessingProcessor;
  let service: { process: jest.Mock; markFailed: jest.Mock };

  beforeEach(() => {
    service = {
      process: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    processor = new VideoProcessingProcessor(
      service as unknown as VideoProcessingService,
    );
  });

  it('should process the video of the job', async () => {
    await processor.process(makeJob(0));

    expect(service.process).toHaveBeenCalledWith('v1');
    expect(service.markFailed).not.toHaveBeenCalled();
  });

  it('should rethrow a transient error for a retry without failing the video', async () => {
    const transient = new Error('storage timeout');
    service.process.mockRejectedValue(transient);

    await expect(processor.process(makeJob(0))).rejects.toBe(transient);
    expect(service.markFailed).not.toHaveBeenCalled();
  });

  it('should mark the video failed on the last attempt and still rethrow', async () => {
    const transient = new Error('storage timeout');
    service.process.mockRejectedValue(transient);

    await expect(processor.process(makeJob(2))).rejects.toBe(transient);
    expect(service.markFailed).toHaveBeenCalledWith('v1', 'storage timeout');
  });

  it('should fail at once with UnrecoverableError when the file is not a video', async () => {
    service.process.mockRejectedValue(
      new UnprocessableMediaException('The file has no video stream'),
    );

    await expect(processor.process(makeJob(0))).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(service.markFailed).toHaveBeenCalledWith(
      'v1',
      'The file has no video stream',
    );
  });
});
