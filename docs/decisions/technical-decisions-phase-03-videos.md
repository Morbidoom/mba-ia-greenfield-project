---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-23
scope_description: "Backend for large video uploads and asynchronous processing: object storage usage, processing queue, video worker (ffprobe/FFmpeg), 10GB direct-to-storage upload, draft pre-registration, metadata and thumbnail extraction, unique video URL, streaming and download delivery, and the video status lifecycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that receives the upload handshake, owns the `videos` table, publishes processing jobs, runs the video worker and serves streaming/download/thumbnail access. Gains three new infrastructure services in `compose.yaml` (object storage, queue broker, worker).
- `next-frontend/` — Frontend deferred: the video interface is explicitly out of scope for this phase (the challenge statement and `docs/project-plan.md` place the player and upload UI in later phases). The cross-layer contracts decided here (TD-02 upload handshake, TD-07 stream/download delivery) are documented so the frontend can consume them later. No frontend-only open decision in this document.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `docs/project-plan.md` and `docs/diagrams/software-arch.mermaid` leave the queue as `TBD`. The API must hand video-processing work to a worker without blocking the request, with retries, and the queue must run as a real service in Docker Compose. This is the main open stack decision of the phase.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq` + `bullmq`)
- Jobs are stored in Redis; producers call `queue.add()`, a `Worker` consumes them. Official NestJS integration (`@nestjs/bullmq`) provides `BullModule.forRootAsync`, `registerQueue`, `@InjectQueue`, `@Processor` + `WorkerHost`.
- **Pros:** First-class NestJS module (documented at docs.nestjs.com/techniques/queues). Built-in retries (`attempts`), exponential `backoff`, `jobId` deduplication, `UnrecoverableError` for non-retryable failures, delayed jobs, events. Redis is a single lightweight container (`redis:7-alpine`). The worker can run in a separate process with the same codebase.
- **Cons:** Adds Redis as new infrastructure. Redis persistence must be configured (AOF) if jobs must survive a broker restart. Not a general-purpose message bus (no fan-out routing like AMQP exchanges).

### Option B: RabbitMQ (`amqplib` / `@golevelup/nestjs-rabbitmq`)
- AMQP broker with exchanges and queues; the API publishes a message, the worker subscribes and acks.
- **Pros:** Mature message broker, flexible routing (topic/fanout), good for future event-driven features (notifications, analytics). Durable queues by default.
- **Cons:** Retries with backoff need manual dead-letter-exchange + TTL plumbing. Heavier container and management UI. NestJS integration is either the generic microservices transport (request/response oriented) or a third-party package. More moving parts for a single job type.

### Option C: pg-boss (queue on PostgreSQL)
- Jobs stored in PostgreSQL tables using `SKIP LOCKED`; no new broker.
- **Pros:** Zero new infrastructure — reuses the existing `db` service. Transactional enqueue with the same database.
- **Cons:** No official NestJS module. Puts queue polling load on the primary database that also serves the API. The challenge explicitly requires a real queue service running in Compose; reusing Postgres would make the "queue" indistinguishable from the database container.

**Recommendation:** **Option A (BullMQ on Redis)** — official NestJS integration, retries/backoff/deduplication out of the box, and a dedicated, lightweight queue container that satisfies the architecture's "Message Queue" box without overloading PostgreSQL.

**Decision:** A (BullMQ on Redis)
**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9.1`, `ioredis@^5.11.1`

**Revisions:**

- 2026-12-23 — _Library line (found while implementing SI-03.4)._ `@nestjs/bullmq@12.x` is published as ESM-only (`"type": "module"`), which the project's CommonJS build and Jest runtime cannot load. The 11.x line (`^11.0.5`) has the same API, supports NestJS 11 and `bullmq@^6`. `bullmq@6` made the Redis client an optional peer dependency, so `ioredis@^5.11.1` is installed explicitly. The decision (BullMQ on Redis) is unchanged.

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** A 10GB file must not travel through the API process — that would hold a connection, memory and an event-loop slice for the whole transfer and is listed as automatic failure in the challenge. The upload protocol is a contract between the backend (handshake endpoints) and any client (the future Next.js frontend), so it is cross-layer.

**Options:**

### Option A: S3 multipart upload with presigned part URLs (direct to storage)
- `POST /videos` pre-registers the video as `draft`, calls `CreateMultipartUpload` and returns one presigned `UploadPart` URL per part. The client `PUT`s each part straight to the object storage and keeps the returned `ETag`s. `POST /videos/:slug/upload/complete` sends the part list; the API calls `CompleteMultipartUpload`, verifies the final size and enqueues processing.
- **Pros:** File bytes never touch the API (zero API memory/CPU per byte). Parts can be uploaded in parallel and retried individually; expired part URLs can be re-signed. Native S3 API — works identically on MinIO (dev) and AWS S3 (prod). Draft pre-registration happens naturally in the first call.
- **Cons:** Client must split the file and track ETags (more client logic). Storage must expose a public endpoint and allow CORS (`ETag` exposed) for browsers. Size limit must be enforced server-side after completion because presigned part URLs do not bound the total size.

### Option B: tus resumable protocol through the API (`@tus/server` + S3 store)
- Client speaks tus (`POST` create, `PATCH` chunks) to an endpoint in the API, which streams chunks into S3.
- **Pros:** Standardized resumable protocol with client libraries (tus-js-client, Uppy).
- **Cons:** Every byte still flows through the API process (bandwidth and CPU on the API tier). Extra protocol and library surface; Express integration and auth must be wired manually.

### Option C: Single multipart/form-data request streamed through the API (busboy → S3)
- API receives the form upload and pipes it to storage without buffering.
- **Pros:** Simplest client (one `<form>` POST).
- **Cons:** 10GB over one HTTP request is fragile (no resume, proxy/body timeouts); bytes go through the API; a dropped connection loses the whole upload.

**Recommendation:** **Option A (presigned multipart, direct to storage)** — the only option where the API never carries the file, which is exactly the non-functional requirement; it maps 1:1 to S3 so production needs no code change.

**Decision:** A (S3 multipart upload with presigned part URLs)
**Libraries:** `@aws-sdk/client-s3@^3.1196.0`, `@aws-sdk/s3-request-presigner@^3.1196.0`

**Limits and parameters (part of the decision):**

- Maximum file size: `10737418240` bytes (10 GiB), validated on `size_bytes` at pre-registration and re-checked against the real object size after completion.
- Part size: `64 MiB` (`67108864` bytes) → 160 parts for 10 GiB, well under S3's 10 000-part limit and above its 5 MiB minimum (only the last part may be smaller).
- Accepted MIME types: `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`.
- Presigned part URLs expire after `3600` seconds; `POST /videos/:slug/upload/parts` re-signs URLs for parts not yet uploaded.

---

## TD-03: Object Storage Usage — Client Library, Buckets and Keys

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The storage technology is already given (S3-compatible: MinIO in development, S3 in production). What remains open is how the backend talks to it and how objects are organized. The canonical environment keys are shared by `env.validation.ts`, `compose.yaml`, `.env.example` and the config factory, so the choice is a cross-component contract.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`), one bucket, per-video key prefix
- One private bucket (`S3_BUCKET`, default `streamtube-videos`) with keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. The client uses `forcePathStyle: true` for MinIO. Two endpoints are configured: `S3_ENDPOINT` (internal Docker network, used by API and worker) and `S3_PUBLIC_ENDPOINT` (host-reachable, used only to sign URLs given to clients). The API ensures the bucket exists on startup.
- **Pros:** Same SDK in dev and prod (only endpoint/credentials change). Presigner covers `UploadPart`, `GetObject` (with `ResponseContentDisposition`). Keys derived from the immutable video `id` never collide and group all artifacts of a video for future cleanup.
- **Cons:** Two endpoint variables to keep consistent. AWS SDK is large (modular, but many transitive packages).

### Option B: MinIO JavaScript SDK (`minio`), separate buckets for originals and thumbnails
- `minio` client with `presignedPutObject`/`presignedGetObject`, buckets `videos` and `thumbnails`.
- **Pros:** Smaller API surface, simpler presign helpers.
- **Cons:** Ties the code to a vendor SDK while production targets AWS S3; multipart presigning is less direct; separate buckets double the bucket provisioning and policy work without a real isolation benefit (both are private).

**Recommendation:** **Option A** — the vendor-neutral S3 SDK keeps the "MinIO in dev, S3 in prod" promise of the architecture, and a single private bucket with `videos/{videoId}/...` keys is the simplest layout that cannot collide.

**Decision:** A (AWS SDK v3, single private bucket, `videos/{videoId}/...` keys, internal + public endpoints)
**Libraries:** `@aws-sdk/client-s3@^3.1196.0`, `@aws-sdk/s3-request-presigner@^3.1196.0`

---

## TD-04: Video Worker Runtime

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram has a dedicated "Video Worker (FFmpeg)" container. The decision is how that worker is built and run relative to the NestJS API, and how it reuses the project's configuration, entities and storage code.

**Options:**

### Option A: Separate Compose service running a NestJS standalone application from the same codebase
- `src/worker.ts` boots `NestFactory.createApplicationContext(WorkerModule)`; `WorkerModule` imports config, TypeORM, BullMQ, storage and the processing module (which holds the `@Processor`). The `video-worker` service uses the same dev image (with FFmpeg installed) and its own entrypoint. The API's `AppModule` never registers the processor, so only the worker consumes jobs.
- **Pros:** Matches the C4 diagram (separate container). CPU-heavy FFmpeg work never competes with HTTP requests. Reuses entities, config factories, Joi validation and storage service with no duplication. Scales independently (`docker compose up --scale video-worker=N`).
- **Cons:** One more container and entrypoint script. Shared image means the API image also carries FFmpeg in development.

### Option B: Processor inside the API process
- Register `@Processor` in `AppModule`; the same Node process serves HTTP and consumes jobs.
- **Pros:** Simplest setup, no new service.
- **Cons:** Contradicts the architecture (no separate worker). Long FFmpeg runs and their child processes share the API container's CPU/memory; the challenge requires a real worker running in Compose.

### Option C: BullMQ sandboxed processor (forked process from the API)
- `registerQueue({ processors: [path] })` forks a child process per job from the API.
- **Pros:** Isolates crashes from the API event loop.
- **Cons:** Still lives inside the API container; sandboxed processors have no dependency injection, so DB/storage access would be rebuilt by hand.

**Recommendation:** **Option A** — a standalone NestJS context in its own container gives real isolation and independent scaling while keeping dependency injection and all project conventions.

**Decision:** A (separate `video-worker` Compose service, NestJS standalone context, same codebase/image)
**Libraries:** `@nestjs/bullmq@^11.0.5`

---

## TD-05: Metadata Extraction and Thumbnail Generation

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** The worker must read duration and technical metadata and extract a frame for the thumbnail. Videos can be 10GB, so copying the whole file into the worker before probing is expensive. The way FFmpeg is invoked also defines the worker image requirements.

**Options:**

### Option A: Spawn `ffprobe`/`ffmpeg` binaries directly (`child_process.execFile`/`spawn`), reading the object through a short-lived presigned GET URL
- `ffprobe -v error -print_format json -show_format -show_streams <url>` returns JSON (duration, streams, codecs, dimensions, bit rate). `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale=... -f image2 pipe:1` returns a JPEG on stdout that is uploaded to storage. FFmpeg reads over HTTP with range requests, so only the container index and the needed frames are downloaded.
- **Pros:** No wrapper library to maintain; JSON output is easy to parse and unit test. No temp disk usage for 10GB files. Arguments passed as an array (`execFile`), no shell injection.
- **Cons:** Requires the `ffmpeg` package in the worker image. Some containers with the index at the end (non-faststart MP4) need more range reads — still far less than a full download.

### Option B: `fluent-ffmpeg` wrapper
- Fluent API around the same binaries.
- **Pros:** Convenient chaining, `ffprobe` helper.
- **Cons:** The npm package is marked as no longer supported (deprecated); adds an unmaintained dependency for a thin layer over two commands.

### Option C: Download the full object to a temp file, then run FFmpeg locally
- Stream `GetObject` to disk, process, delete.
- **Pros:** Works with any input, simplest mental model.
- **Cons:** Needs up to 10GB of scratch disk per concurrent job and a full transfer before any work starts.

**Recommendation:** **Option A** — direct binaries over a presigned URL avoid both an unmaintained dependency and multi-gigabyte temp files.

**Decision:** A (direct `ffprobe`/`ffmpeg` over presigned GET URL)
**Libraries:** — (system package `ffmpeg` in the dev image; Node `child_process`)

**Parameters (part of the decision):** thumbnail taken at 10% of the duration (clamped to `[0, duration − 0.1s]`, `0` when duration is unknown), JPEG, scaled to at most 1280 px wide keeping aspect ratio, stored at `videos/{videoId}/thumbnail.jpg`. Metadata persisted: `duration_seconds`, `width`, `height` and a `metadata` JSON with `format_name`, `bit_rate`, `video_codec`, `audio_codec`, `frame_rate`.

---

## TD-06: Unique Video URL Strategy

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a public identifier for its URL that never collides. The identifier appears in every public route and will be used by the frontend's watch page, so it is a cross-layer contract.

**Options:**

### Option A: Random 11-character base62 slug (YouTube-style), unique index + retry
- Generated with `crypto.randomInt` over `[0-9A-Za-z]` at pre-registration; stored in `videos.slug` with a unique index; on the (astronomically rare) unique violation, regenerate and retry.
- **Pros:** Short, URL-safe, non-sequential (does not leak volume or allow enumeration), independent of the title so it never changes when the video is edited (Phase 04). 62¹¹ ≈ 5.2 × 10¹⁹ space.
- **Cons:** Not human-readable.

### Option B: UUID in the URL
- Use the primary key directly.
- **Pros:** Zero extra code, already unique.
- **Cons:** Long, ugly URLs; couples the public URL to the internal primary key.

### Option C: Title slug + random suffix
- `meu-video-a1b2`.
- **Pros:** Readable, SEO-friendly.
- **Cons:** The title is editable in Phase 04 (URL would change or drift from the title); needs transliteration; longer collision handling.

**Recommendation:** **Option A** — short, stable and non-enumerable; the retry-on-unique-violation pattern already exists in the project (`ChannelsService`).

**Decision:** A (11-char base62 random slug, unique index + retry)
**Libraries:** —

---

## TD-07: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Playback must start without downloading the whole file (HTTP range requests / `206 Partial Content`), and users must be able to download the original. The architecture diagram states that the frontend "streams from Object Storage". The bucket is private (TD-03).

**Options:**

### Option A: API authorizes, then redirects (`302`) to a short-lived presigned GET URL; storage serves ranges
- `GET /videos/:slug/stream` and `GET /videos/:slug/download` check that the video exists and is `ready`, then redirect to a presigned `GetObject` URL (download adds `ResponseContentDisposition: attachment; filename="..."`). The storage answers `Range` requests with `206 Partial Content` natively. Same for `GET /videos/:slug/thumbnail`.
- **Pros:** Matches the architecture (frontend streams from storage). Video bytes never pass through the API. Range/seek support is native S3 behavior, also on a CDN later. Access control stays in the API (only `ready` videos; Phase 04 visibility rules plug in here).
- **Cons:** URLs expire (players must re-request the API route, which is stable). Clients follow one redirect.

### Option B: API proxies bytes, parsing `Range` and answering `206`
- API calls `GetObject` with the `Range` header and pipes the body.
- **Pros:** Single origin, stable URL, full control of headers.
- **Cons:** Every streamed byte goes through the API (contradicts the diagram and loads the API tier); re-implements range parsing.

### Option C: Public-read bucket and direct object URLs
- **Pros:** Simplest.
- **Cons:** No access control at all — drafts, failed uploads and future unlisted videos would be readable by anyone who guesses the key.

**Recommendation:** **Option A** — keeps access control in the API and the byte transfer (with native range support) in the storage, exactly as the architecture diagram draws it.

**Decision:** A (302 redirect to presigned GET URL; storage serves `206 Partial Content`)
**Libraries:** `@aws-sdk/s3-request-presigner@^3.1196.0`

**Revisions:**

- 2026-12-23 — _Access rule (resolves AMB-1 in `phase-03-videos/validation.md`)._ Stream, download and thumbnail routes are public (`@Public()`) and only serve videos with status `ready`; any other status, or an unknown slug, answers `404 VIDEO_NOT_FOUND` (no information about drafts leaks). This follows the project plan's neighbor phase (Fase 05: "Acesso anônimo à visualização de vídeos", "Botão de download do vídeo"); visibility rules (unlisted) are Fase 04 and will plug into the same check.

**Parameters (part of the decision):** presigned GET URLs expire after `3600` seconds; stream and thumbnail redirects use `inline` disposition, download uses `attachment` with the original file name.

---

## TD-08: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** The video moves through upload and processing asynchronously; the database must reflect where it is, and failures must leave a clear state instead of a video stuck forever.

**Options:**

### Option A: Four states `draft → processing → ready | failed`, retries with backoff, terminal `failed` with reason
- `draft` on pre-registration (upload in progress); `processing` when the upload is completed and the job is enqueued; `ready` after metadata + thumbnail succeed; `failed` with `processing_error` when the job exhausts its retries (3 attempts, exponential backoff starting at 5s) or hits a non-retryable error (file is not a video → `UnrecoverableError`). The processor is idempotent: it only acts on videos in `processing`, so a duplicate delivery is a no-op. Enqueue uses `jobId = video-process:{videoId}` to deduplicate.
- **Pros:** Mirrors the challenge's example cycle exactly. Retries absorb transient storage/network errors; permanent failures are visible immediately. Idempotency makes at-least-once delivery safe.
- **Cons:** `draft` mixes "uploading" and, in Phase 04, "not yet published" semantics; Phase 04 may need a separate visibility/publication field.

### Option B: Five states with a separate `uploading` state
- `uploading → uploaded → processing → ready | failed`.
- **Pros:** Finer-grained status.
- **Cons:** States not requested by the plan; more transitions to test; `draft` is the term the plan uses.

**Recommendation:** **Option A** — exactly the cycle the plan describes, with explicit retry and terminal-failure semantics.

**Decision:** A (`draft → processing → ready | failed`, 3 attempts with exponential backoff, idempotent processor)
**Libraries:** `bullmq@^6.9.1`

**Revisions:**

- 2026-12-23 — _Job id format (found by `/plan-resolve` while confirming the library)._ BullMQ 6.9.1 rejects custom job ids containing `:` (`Custom Id cannot contain :`). The deduplication id becomes `video-process-{videoId}`; the semantics of the decision are unchanged.

---

## TD-09: Local S3-compatible Storage Image

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The architecture says "S3 or MinIO" and the challenge expects MinIO locally. Upstream MinIO stopped publishing community Docker images in October 2025 and its repository was archived in April 2026; `minio/minio` can no longer be pulled from Docker Hub. The Compose service needs an image that can actually be pulled today.

**Options:**

### Option A: `pgsty/minio` — community-maintained MinIO fork, pinned release
- Same server binary lineage, same `server /data --console-address :9001` command and `MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD` variables, multi-arch. Pinned to `RELEASE.2026-08-04T00-00-00Z`.
- **Pros:** Drop-in for MinIO configuration and API; keeps the architecture's "MinIO" choice. Pullable from Docker Hub.
- **Cons:** Best-effort community maintenance (not MinIO, Inc.); must be pinned and reviewed on upgrades.

### Option B: RustFS (`rustfs/rustfs`)
- New S3-compatible server written in Rust.
- **Pros:** Actively developed, MinIO-like console.
- **Cons:** Different configuration and still a release-candidate; diverges from the architecture's naming.

### Option C: SeaweedFS (`chrislusf/seaweedfs`) S3 gateway
- **Pros:** Mature project.
- **Cons:** Different operating model (master/volume/filer); S3 auth needs a JSON config file; heavier to set up for local dev.

**Recommendation:** **Option A** — the least-surprise replacement: it is still MinIO for configuration and the S3 API, so nothing else in the plan changes.

**Decision:** A (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`)
**Libraries:** — (container image only)

---

## TD-10: Owner Access to Videos That Are Not Ready

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)"

**Context:** Added by `/research` after `plan-validate` raised MD-1. The uploader must follow the status of a video that is still `draft`, `processing` or `failed`, while the same video's public route (`GET /videos/:slug`) must stay anonymous and hide non-ready videos (TD-07 revision). The inherited `JwtAuthGuard` (phase-02-auth/TD-02) returns `true` on `@Public()` routes without reading the token.

**Options:**

### Option A: Optional authentication on public routes
- On a `@Public()` route the guard still tries to verify a `Bearer` token when one is sent: a valid token attaches `request.user`; a missing or invalid token is ignored (the request proceeds anonymously, exactly as today). `GET /videos/:slug` returns any status to the owner and only `ready` videos to everyone else.
- **Pros:** One canonical resource URL per video for every client. No new route shape. Fully backward compatible: public routes still never answer `401`.
- **Cons:** Touches an inherited guard (small, covered by its unit tests); handlers must treat `user` as optional.

### Option B: Separate owner-only endpoint (`GET /videos/:slug/status`)
- Keep the guard untouched; add an authenticated sub-resource that returns the status fields.
- **Pros:** No change to Phase 02 code.
- **Cons:** Two representations of the same video; the client must know which one to call; Phase 04 (owner editing) would add a third.

**Recommendation:** **Option A** — one resource, one URL; the guard change is additive and keeps every existing behavior.

**Decision:** A (optional authentication on `@Public()` routes)

**Libraries:** —

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Message Queue Technology | BullMQ on Redis | A (BullMQ on Redis) |
| TD-02 | Cross-layer | Upload Strategy for Files up to 10GB | Presigned multipart, direct to storage | A (S3 multipart upload with presigned part URLs) |
| TD-03 | Backend | Object Storage Usage — Client, Buckets and Keys | AWS SDK v3, single bucket, per-video prefix | A (AWS SDK v3, single private bucket, `videos/{videoId}/...` keys) |
| TD-04 | Backend | Video Worker Runtime | Separate Compose service, NestJS standalone context | A (separate `video-worker` service) |
| TD-05 | Backend | Metadata Extraction and Thumbnail Generation | Direct ffprobe/ffmpeg over presigned URL | A (direct binaries over presigned GET URL) |
| TD-06 | Cross-layer | Unique Video URL Strategy | 11-char base62 random slug | A (11-char base62 slug + retry) |
| TD-07 | Cross-layer | Streaming and Download Delivery | 302 redirect to presigned GET URL | A (302 to presigned URL; storage serves 206) |
| TD-08 | Backend | Video Status Lifecycle and Failure Handling | draft → processing → ready \| failed | A (4 states, 3 attempts, idempotent processor) |
| TD-09 | Repo-wide | Local S3-compatible Storage Image | `pgsty/minio` pinned | A (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`) |
| TD-10 | Backend | Owner Access to Videos That Are Not Ready | Optional auth on public routes | A (optional authentication on `@Public()` routes) |
