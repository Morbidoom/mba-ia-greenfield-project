---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    source: "https://docs.nestjs.com/techniques/queues"
    fetched_at: "2026-12-23T13:10:00+00:00"
  bullmq:
    version: "^6.9.1"
    source: "https://docs.bullmq.io/guide/nestjs/ + installed typings (node_modules/bullmq/dist/esm)"
    fetched_at: "2026-12-23T13:10:00+00:00"
  ioredis:
    version: "^5.11.1"
    source: "bullmq peerDependencies (node_modules/bullmq/package.json) + https://docs.bullmq.io/guide/nestjs/"
    fetched_at: "2026-12-23T13:31:00+00:00"
  "@aws-sdk/client-s3":
    version: "^3.1196.0"
    source: "https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/migrate-s3.html + installed typings"
    fetched_at: "2026-12-23T13:10:00+00:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1196.0"
    source: "https://docs.aws.amazon.com/sdk-for-javascript/v3/developer-guide/migrate-s3.html + installed typings"
    fetched_at: "2026-12-23T13:10:00+00:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-23T13:32:02+00:00"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this phase. Versions are the ones resolved in `nestjs-project/package-lock.json`. Context7 was not reachable from the session that ran this stage, so each entry was confirmed against the official documentation page listed in `source` and cross-checked against the installed type definitions (`.d.ts`) of the exact version. Re-fetch when the underlying TD changes.

## @nestjs/bullmq

**Maps to:** `phase-03-videos/TD-01`, `phase-03-videos/TD-04`. Pinned to the **11.x** line: `@nestjs/bullmq@12` ships as ESM-only (`"type": "module"`) and cannot be `require`d by the project's CommonJS build/Jest (`SyntaxError: Unexpected token 'export'`). `11.0.5` peers: `@nestjs/common`/`@nestjs/core` `^10 || ^11`, `bullmq` `^3 || ^4 || ^5 || ^6`.

### Root connection (async, from a `registerAs` factory)

```typescript
BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port },
  }),
});
```

### Queue registration, producer and consumer

```typescript
BullModule.registerQueue({ name: 'video-processing' });

@Injectable()
export class VideosService {
  constructor(@InjectQueue('video-processing') private readonly queue: Queue) {}
}
await queue.add('video.process', { videoId }, { jobId, attempts: 3, backoff: { type: 'exponential', delay: 5000 } });

@Processor('video-processing')
export class VideoProcessingProcessor extends WorkerHost {
  async process(job: Job<VideoProcessJobData>): Promise<void> { /* ... */ }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) { /* ... */ }
}
```

- A `@Processor` class is only started where its module is imported — importing it in a standalone context (`NestFactory.createApplicationContext`) and **not** in `AppModule` keeps consumption out of the API process (TD-04).
- `WorkerHost.worker` exposes the underlying `Worker` (used in tests to `close()` it deterministically).

## bullmq

**Maps to:** `phase-03-videos/TD-01`, `phase-03-videos/TD-08`.

- `JobsOptions`: `attempts`, `backoff: { type: 'exponential', delay }`, `jobId` (adding a job whose `jobId` already exists is a no-op → deduplication), `removeOnComplete`, `removeOnFail`.
- `Job.attemptsMade` — number of attempts that already failed **before** the current one finishes; on the last attempt `job.attemptsMade + 1 >= (job.opts.attempts ?? 1)`.
- `UnrecoverableError` (`import { UnrecoverableError } from 'bullmq'`) — throwing it from `process()` fails the job immediately, skipping the remaining attempts.
- `Queue.getJob(jobId)` returns the stored job (used by integration tests to assert the enqueue).
- Custom `jobId` restrictions (verified in `bullmq/dist/cjs/classes/job.js` of 6.9.1): it **cannot be an integer** and **cannot contain `:`** (`Error: Custom Id cannot contain :`). The plan uses `video-process-{videoId}`.

## ioredis

**Maps to:** `phase-03-videos/TD-01`. In `bullmq@6` the Redis client is an **optional peer dependency** (`ioredis`, `redis` or `pg` backends). Without it, creating a `Queue`/`Worker` with plain `connection: { host, port }` options fails with `BullMQ could not load the optional 'ioredis' package`. Installing `ioredis` keeps the documented `connection` options working unchanged.

## @aws-sdk/client-s3

**Maps to:** `phase-03-videos/TD-02`, `phase-03-videos/TD-03`.

### Client for MinIO/S3

```typescript
new S3Client({
  region: cfg.region,
  endpoint: cfg.endpoint,          // http://minio:9000 inside Docker
  forcePathStyle: true,            // MinIO requires path-style addressing
  credentials: { accessKeyId: cfg.accessKey, secretAccessKey: cfg.secretKey },
});
```

### Commands used

| Command | Purpose |
|---------|---------|
| `HeadBucketCommand` / `CreateBucketCommand` | ensure the bucket exists at startup |
| `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` → `UploadId` | start the upload (TD-02) |
| `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` | signed per part, never executed by the API |
| `CompleteMultipartUploadCommand({ ..., MultipartUpload: { Parts: [{ PartNumber, ETag }] } })` | finish the upload; parts must be in ascending `PartNumber` order |
| `HeadObjectCommand` → `ContentLength` | verify the final size (≤ 10 GiB and equal to `size_bytes`) |
| `PutObjectCommand({ Body: Buffer, ContentType: 'image/jpeg' })` | store the thumbnail |
| `GetObjectCommand({ ResponseContentDisposition, ResponseContentType })` | signed for stream/download/thumbnail |
| `DeleteObjectCommand` | discard an oversized/mismatched upload |

- `GetObject` returns a stream in v3 — it must be consumed (or destroyed) to free the socket; this phase never downloads objects through the API.
- Errors are instances of `S3ServiceException` with `name` (`NoSuchKey`, `NoSuchBucket`, `InvalidPart`, `NoSuchUpload`, `NotFound` for `HEAD`).

## @aws-sdk/s3-request-presigner

**Maps to:** `phase-03-videos/TD-02`, `phase-03-videos/TD-07`.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
const url = await getSignedUrl(publicClient, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn: 3600 });
```

- The host is part of the SigV4 signature. URLs handed to clients are signed with a second `S3Client` configured with `S3_PUBLIC_ENDPOINT` (host-reachable) — signing with the internal client and rewriting the host would invalidate the signature. Signing is a local computation: the public client never opens a connection.
- URLs used by the worker (FFmpeg input) are signed with the internal client.
