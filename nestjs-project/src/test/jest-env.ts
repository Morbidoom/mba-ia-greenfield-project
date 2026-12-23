// Jest setupFile (runs after `dotenv/config`): isolates the test run from the
// development data and from the `video-worker` container.
//
// - QUEUE_PREFIX / S3_BUCKET: tests use their own Redis key prefix and bucket,
//   so the Compose worker never consumes test jobs and dev objects are untouched.
// - S3_PUBLIC_ENDPOINT: tests run inside the `nestjs-api` container, where the
//   host-facing endpoint (localhost:9000) is not reachable. Signing client URLs
//   with the internal endpoint lets tests follow them like a browser would.
process.env.QUEUE_PREFIX = 'streamtube-test';
process.env.S3_BUCKET = 'streamtube-videos-test';
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://minio:9000';
