---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-23T13:32:32+00:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-23T13:25:53+00:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-23T13:32:32+00:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o ciclo completo do vídeo no backend: pré-cadastro como rascunho, upload de até 10GB direto para o object storage (sem passar pela API), processamento assíncrono em fila por um worker FFmpeg separado (duração, metadados e thumbnail), URL única por vídeo, streaming com range requests e download — com MinIO, Redis e o worker subindo no Docker Compose junto com a API.

---

## Step Implementations

### SI-03.1 — Dependências, namespaces de configuração e infraestrutura no Compose

**Description:** Instala as libs da fase, cria os namespaces `storage` e `queue` seguindo o padrão `registerAs` da Fase 01 e adiciona MinIO e Redis ao `compose.yaml`, com FFmpeg na imagem de desenvolvimento (o serviço `video-worker` entra no SI-03.8, junto com o entrypoint que ele executa).

**Technical actions:**

1. Instalar `@nestjs/bullmq@^12.1.0`, `bullmq@^6.9.1`, `@aws-sdk/client-s3@^3.1196.0`, `@aws-sdk/s3-request-presigner@^3.1196.0` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-03`)
2. Criar `src/config/storage.config.ts` — `registerAs('storage', ...)` com `S3_ENDPOINT` (default `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (default `http://localhost:9000`), `S3_REGION` (default `us-east-1`), `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET` (default `streamtube-videos`), `S3_PRESIGNED_URL_EXPIRATION_SECONDS` (default `3600`) (per `phase-03-videos/TD-03`, `phase-03-videos/TD-07`)
3. Criar `src/config/queue.config.ts` — `registerAs('queue', ...)` com `REDIS_HOST` (default `redis`), `REDIS_PORT` (default `6379`), `QUEUE_PREFIX` (default `streamtube`) (per `phase-03-videos/TD-01`)
4. Atualizar `src/config/env.validation.ts` (Joi: `S3_ACCESS_KEY`/`S3_SECRET_KEY` obrigatórios, demais com default) e `.env.example`; registrar os dois namespaces no `ConfigModule.forRoot` do `AppModule`
5. Atualizar `compose.yaml` — serviços `minio` (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`, `server /data --console-address ":9001"`, portas 9000/9001, volume nomeado, CORS liberado para desenvolvimento), `redis` (`redis:7-alpine`, AOF, healthcheck `redis-cli ping`); `nestjs-api` passa a depender de `minio` e `redis`; `Dockerfile.dev` instala `ffmpeg` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-09`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: S3 keys obrigatórias, defaults de storage/queue | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `nestjs-api`, `db`, `mailpit`, `minio` e `redis`; `docker compose exec redis redis-cli ping` retorna `PONG`; `ffmpeg -version` funciona dentro de `nestjs-api`
- Subir a aplicação sem `S3_ACCESS_KEY` falha na validação Joi do bootstrap
- A suíte existente (unit, integration, e2e) continua verde

---

### SI-03.2 — StorageModule (adaptador S3)

**Description:** Encapsula todo acesso ao object storage num `StorageService` reutilizado pela API e pelo worker, com dois clientes S3 (interno para operações, público só para assinar URLs entregues a clientes).

**Technical actions:**

1. Criar `src/storage/storage.constants.ts` — `STORAGE_KEYS.videoOriginal(videoId)` → `videos/{videoId}/original` e `STORAGE_KEYS.videoThumbnail(videoId)` → `videos/{videoId}/thumbnail.jpg` (per `phase-03-videos/TD-03`)
2. Criar `src/storage/storage.service.ts` — `StorageService` com `onModuleInit` garantindo o bucket (`HeadBucket` → `CreateBucket`), `createMultipartUpload`, `presignUploadParts`, `completeMultipartUpload`, `abortMultipartUpload`, `getObjectSize`, `putObject`, `deleteObject`, `presignGetObject(key, { audience: 'public' | 'internal', disposition, contentType })` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-07`)
3. Criar `src/storage/storage.module.ts` — provê e exporta `StorageService`
4. Criar `src/storage/storage.errors.ts` — `isS3ErrorNamed(err, ...names)` para traduzir `InvalidPart`/`NoSuchUpload`/`NotFound` sem `any`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: multipart com URLs pré-assinadas (PUT real), tamanho, GET pré-assinado com `Range` → `206`, `Content-Disposition` de download, put/delete | `src/storage/storage.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — config `storage` e serviço `minio`

**Acceptance criteria:**

- Um objeto enviado em 2 partes por URLs pré-assinadas é concluído e `getObjectSize` retorna a soma das partes
- Um GET na URL pré-assinada com `Range: bytes=0-99` retorna `206` com 100 bytes
- A URL de download traz `Content-Disposition: attachment; filename="..."`

---

### SI-03.3 — Entidade `Video` e migration

**Description:** Cria a tabela `videos` ligada ao canal, com status, chaves de storage, metadados e slug único.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` — `@Entity('videos')` conforme Data Model; enum `VideoStatus` (`draft`, `processing`, `ready`, `failed`); transformer `bigint → number` em `size_bytes`; `@ManyToOne(() => Channel)` com `onDelete: 'CASCADE'` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
2. Adicionar `@OneToMany(() => Video, (video) => video.channel)` em `src/channels/entities/channel.entity.ts`
3. Gerar `src/database/migrations/<timestamp>-CreateVideos.ts` com `npm run migration:generate` e revisar o SQL (enum, unique em `slug`, índice em `channel_id`, FK com cascade)
4. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrá-lo no `AppModule`
5. Atualizar `cleanAllTables` (apaga `videos` primeiro) e `src/database/migrations.integration-spec.ts` (nova migration, tabela e enum `videos_status_enum`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: slug único, status default `draft`, enum, bigint → number, cascade ao remover canal | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: aplica e reverte as três migrations | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` cria `videos` com todas as colunas, constraints e índices
- Inserir dois vídeos com o mesmo `slug` falha por unique constraint
- Um vídeo novo tem `status = 'draft'`; `size_bytes = 10737418240` volta como `number`

---

### SI-03.4 — QueueModule e contrato do job de processamento

**Description:** Configura a conexão BullMQ compartilhada por API e worker e define, num único lugar, nome da fila, nome do job, payload e opções de retry.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` — `BullModule.forRootAsync` lendo `queueConfig` (`connection: { host, port }`, `prefix`) (per `phase-03-videos/TD-01`)
2. Criar `src/video-processing/video-processing.constants.ts` — `VIDEO_PROCESSING_QUEUE = 'video-processing'`, `VIDEO_PROCESS_JOB = 'video.process'`, `VIDEO_PROCESS_JOB_OPTIONS` (`attempts: 3`, `backoff: { type: 'exponential', delay: 5000 }`, `removeOnComplete: 1000`, `removeOnFail: 5000`), `videoProcessJobId(videoId)` → `video-process-{videoId}` (per `phase-03-videos/TD-08`)
3. Criar `src/video-processing/video-processing.types.ts` — `VideoProcessJobData { videoId: string }`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Integration: conecta no Redis real, `add` com o mesmo `jobId` duas vezes guarda um job só | `src/queue/queue.module.integration-spec.ts` |

**Dependencies:** SI-03.1 — config `queue` e serviço `redis`

**Acceptance criteria:**

- Um job adicionado com `jobId = video-process-{uuid}` é recuperado com `queue.getJob(jobId)` e o payload `{ videoId }`
- Adicionar de novo o mesmo `jobId` não cria um segundo job

---

### SI-03.5 — Pré-cadastro do vídeo e handshake do upload

**Description:** `POST /videos` cria o vídeo como rascunho com slug único e já devolve as URLs pré-assinadas das partes; `POST /videos/:slug/upload/parts` reassina partes cujas URLs expiraram.

**Technical actions:**

1. Criar `src/videos/video-slug.util.ts` — `generateVideoSlug()` com 11 caracteres base62 via `crypto.randomInt` (per `phase-03-videos/TD-06`)
2. Criar DTOs `src/videos/dto/create-video.dto.ts`, `request-upload-parts.dto.ts` e de resposta `video-response.dto.ts`, `video-upload-response.dto.ts`; constantes `src/videos/videos.constants.ts` (`MAX_VIDEO_SIZE_BYTES`, `UPLOAD_PART_SIZE_BYTES`, `ALLOWED_VIDEO_MIME_TYPES`) (per `phase-03-videos/TD-02`)
3. Adicionar `findByUserId(userId)` em `ChannelsService` e as exceções `VideoNotFoundException`, `ChannelNotFoundException`, `VideoUploadNotPendingException` em `src/common/exceptions/domain.exception.ts`
4. Criar `src/videos/videos.service.ts` — `createDraft` (canal do usuário, id gerado, `CreateMultipartUpload`, insert com retry de slug em unique violation, compensação `AbortMultipartUpload` se o insert falhar, URLs de todas as partes) e `presignUploadParts` (dono + status `draft` + números de parte válidos) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-06`, `phase-03-videos/TD-08`)
5. Criar `src/videos/videos.controller.ts` com `POST /videos` (201) e `POST /videos/:slug/upload/parts` (200), documentados no OpenAPI; registrar `StorageModule`, `ChannelsModule` no `VideosModule`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generateVideoSlug` | Unit: tamanho, alfabeto, aleatoriedade | `src/videos/video-slug.util.spec.ts` |
| `VideosService` | Unit: cálculo de partes, retry de slug, compensação, dono/status | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: rascunho persistido + multipart criado no MinIO real | `src/videos/videos.service.integration-spec.ts` |
| `POST /videos`, `POST /videos/:slug/upload/parts` | E2E: 201/200, 400, 401, 404 | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` autenticado com `{ title, file_name, content_type: 'video/mp4', size_bytes }` retorna `201` com `status: 'draft'`, `slug` de 11 caracteres e `upload.parts` com `ceil(size_bytes / 67108864)` URLs
- `size_bytes` acima de `10737418240` ou `content_type` fora da lista retorna `400` com `error: "VALIDATION_ERROR"`
- Sem token retorna `401`; reassinar partes de vídeo de outro usuário retorna `404 VIDEO_NOT_FOUND`

---

### SI-03.6 — Conclusão do upload e enfileiramento do processamento

**Description:** `POST /videos/:slug/upload/complete` fecha o multipart, confere o tamanho real, muda o vídeo para `processing` e publica o job.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` — `parts: { part_number, etag }[]` (per `phase-03-videos/TD-02`)
2. Adicionar `InvalidUploadPartsException` (400) e `UploadSizeMismatchException` (422) em `domain.exception.ts`
3. Implementar `VideosService.completeUpload` — dono + `draft`; `CompleteMultipartUpload` com partes ordenadas (`InvalidPart`/`NoSuchUpload` → `INVALID_UPLOAD_PARTS`); `getObjectSize` ≠ `size_bytes` → apaga o objeto, marca `failed` e lança `UPLOAD_SIZE_MISMATCH`; senão `status = processing`, `upload_id = null` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-08`)
4. Publicar `video.process` com `VIDEO_PROCESS_JOB_OPTIONS` e `jobId` determinístico via `@InjectQueue(VIDEO_PROCESSING_QUEUE)`; registrar `BullModule.registerQueue` e `QueueModule` no `VideosModule` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-08`)
5. Adicionar `POST /videos/:slug/upload/complete` (202) ao controller

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.completeUpload` | Unit: ordenação de partes, mismatch, status inválido, enfileiramento | `src/videos/videos.service.spec.ts` |
| `VideosService.completeUpload` | Integration: upload real no MinIO → `processing` + job no Redis | `src/videos/videos.service.integration-spec.ts` |
| `POST /videos/:slug/upload/complete` | E2E: 202, 409, 400, 404 | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.4, SI-03.5

**Acceptance criteria:**

- Depois de enviar as partes, `POST /videos/:slug/upload/complete` retorna `202` com `status: 'processing'` e existe o job `video-process-{id}` na fila
- Concluir de novo o mesmo vídeo retorna `409 VIDEO_UPLOAD_NOT_PENDING`
- ETag inválido retorna `400 INVALID_UPLOAD_PARTS`; arquivo maior que o declarado retorna `422 UPLOAD_SIZE_MISMATCH` e o vídeo fica `failed`

---

### SI-03.7 — Adaptador FFmpeg (ffprobe e extração de frame)

**Description:** Isola a chamada aos binários `ffprobe`/`ffmpeg` num serviço do worker e a interpretação da saída em funções puras.

**Technical actions:**

1. Criar `src/video-processing/media-probe.util.ts` — `parseProbeOutput(json)` → `{ durationSeconds, width, height, hasVideoStream, metadata: { format_name, bit_rate, video_codec, audio_codec, frame_rate } }` e `thumbnailTimestamp(durationSeconds)` (10% da duração, limitado a `duration − 0.1`) (per `phase-03-videos/TD-05`)
2. Criar `src/video-processing/media-probe.service.ts` — `probe(input)` via `execFile('ffprobe', [...])` e `extractFrame(input, atSeconds)` via `execFile('ffmpeg', [...])` devolvendo o JPEG em `Buffer` (≤1280 px de largura), com timeout e `maxBuffer` (per `phase-03-videos/TD-05`)
3. Adicionar `UnprocessableMediaException` em `src/video-processing/video-processing.errors.ts` (arquivo sem stream de vídeo / ffprobe falhou na leitura)
4. Criar a fixture `test/fixtures/sample.mp4` (2 s, 320×240, H.264 + AAC, gerada com FFmpeg)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `parseProbeOutput`, `thumbnailTimestamp` | Unit: frame rate fracionário, sem áudio, sem vídeo, duração ausente | `src/video-processing/media-probe.util.spec.ts` |
| `MediaProbeService` | Integration: ffprobe/ffmpeg reais na fixture e num arquivo que não é vídeo | `src/video-processing/media-probe.service.integration-spec.ts` |

**Dependencies:** SI-03.1 — FFmpeg na imagem

**Acceptance criteria:**

- `probe` na fixture retorna duração ≈ 2 s, `320×240`, `video_codec: 'h264'`, `audio_codec: 'aac'`
- `extractFrame` retorna um JPEG válido (começa com `FF D8`)
- Um arquivo texto renomeado para `.mp4` gera `UnprocessableMediaException`

---

### SI-03.8 — Worker: serviço de processamento, processor e entrypoint

**Description:** Implementa o consumidor da fila num contexto NestJS standalone em container próprio, com idempotência e política de falha.

**Technical actions:**

1. Criar `src/video-processing/video-processing.service.ts` — `process(videoId)` (só age em `processing`; ffprobe pela URL pré-assinada interna; thumbnail; `putObject`; grava duração, dimensões, `metadata`, `thumbnail_key`, `processed_at`, `status = ready`) e `markFailed(videoId, reason)` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-08`)
2. Criar `src/video-processing/video-processing.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` estendendo `WorkerHost`; `UnprocessableMediaException` → `markFailed` + `UnrecoverableError`; última tentativa → `markFailed` + rethrow; demais erros → rethrow para retry (per `phase-03-videos/TD-08`)
3. Criar `src/video-processing/video-processing.module.ts` e `src/worker.module.ts` (config, TypeORM, `QueueModule`, `StorageModule`, `VideoProcessingModule` — sem controllers) (per `phase-03-videos/TD-04`)
4. Criar `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks`), `tsconfig.worker.json` (saída em `dist-worker/` para não colidir com o watch da API) e scripts `start:worker`/`start:worker:dev`; adicionar o serviço `video-worker` ao `compose.yaml` (mesma imagem da API, aguarda `node_modules` e roda `start:worker:dev`, depende de `db`, `redis` e `minio`) (per `phase-03-videos/TD-04`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingService` | Unit: idempotência, vídeo ausente, sem stream de vídeo | `src/video-processing/video-processing.service.spec.ts` |
| `VideoProcessingProcessor` | Unit: política de falha por tentativa | `src/video-processing/video-processing.processor.spec.ts` |
| `VideoProcessingService` | Integration: fixture no MinIO real → `ready` com metadados e thumbnail no storage | `src/video-processing/video-processing.service.integration-spec.ts` |

**Dependencies:** SI-03.4, SI-03.6, SI-03.7

**Acceptance criteria:**

- Processar um vídeo `processing` com a fixture deixa `status = ready`, `duration_seconds ≈ 2`, `width = 320`, `height = 240` e o objeto `videos/{id}/thumbnail.jpg` existe
- Processar um vídeo que não está em `processing` não altera nada
- O container `video-worker` sobe com `docker compose up -d` e loga que está consumindo `video-processing`

---

### SI-03.9 — Leitura, streaming, download e thumbnail

**Description:** Expõe a URL única do vídeo e as rotas públicas de entrega, e estende o guard para reconhecer o dono em rotas públicas.

**Technical actions:**

1. Estender `src/auth/guards/jwt-auth.guard.ts` — em rotas `@Public()`, um Bearer válido anexa `request.user`; ausente/inválido é ignorado (per `phase-03-videos/TD-10`)
2. Implementar `VideosService.findBySlugForViewer(slug, viewerUserId?)` — dono vê qualquer status, demais só `ready`; e `getStreamUrl`, `getDownloadUrl`, `getThumbnailUrl` (só `ready`, URL pública pré-assinada com `inline`/`attachment`) (per `phase-03-videos/TD-07`)
3. Adicionar ao controller `GET /videos/:slug` (200), `GET /videos/:slug/stream`, `GET /videos/:slug/download`, `GET /videos/:slug/thumbnail` (302 via `@Redirect()`), todos `@Public()`, documentados no OpenAPI (per `phase-03-videos/TD-07`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `JwtAuthGuard` | Unit: rota pública com token válido, inválido e sem token | `src/auth/guards/jwt-auth.guard.spec.ts` |
| `VideosService` (leitura/entrega) | Unit: regras de visibilidade e disposição | `src/videos/videos.service.spec.ts` |
| Rotas `GET /videos/:slug*` | E2E: 200/302/404, dono × anônimo | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.5, SI-03.8

**Acceptance criteria:**

- `GET /videos/:slug` de vídeo `ready` retorna `200` para anônimo com `stream_url`, `download_url`, `thumbnail_url`
- `GET /videos/:slug` de vídeo `processing` retorna `404` para anônimo e `200` para o dono
- `GET /videos/:slug/stream` retorna `302`; seguir o `Location` com `Range: bytes=0-1023` retorna `206 Partial Content`
- Todos os testes existentes de auth continuam verdes (rotas públicas nunca retornam `401`)

---

### SI-03.10 — Fluxo ponta a ponta, OpenAPI e documentação de IA

**Description:** Prova o fluxo completo com a infraestrutura real e deixa contrato e documentação coerentes com o código.

**Technical actions:**

1. Completar `test/videos.e2e-spec.ts` com o fluxo upload → complete → worker real (o `WorkerModule` sobe no próprio teste) → `ready` → stream `206` → download → thumbnail, e o caminho de falha (arquivo que não é vídeo → `failed`)
2. Criar `src/test/jest-env.ts` (setupFile) isolando os testes: `QUEUE_PREFIX=streamtube-test`, `S3_BUCKET=streamtube-videos-test`, `S3_PUBLIC_ENDPOINT = S3_ENDPOINT` (URLs assinadas alcançáveis de dentro do container)
3. Regenerar `nestjs-project/openapi.json` (`npm run openapi:export`)
4. Atualizar `nestjs-project/CLAUDE.md` e o `CLAUDE.md` raiz com a seção de vídeos (módulos, endpoints, fila/worker, storage, serviços do Compose, comandos)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo completo de vídeo | E2E: upload direto, processamento real, streaming `206`, download, thumbnail, falha | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.9

**Acceptance criteria:**

- O e2e de vídeos passa com MinIO, Redis e FFmpeg reais, sem mocks de infraestrutura
- `openapi.json` contém os 7 endpoints de vídeo
- Definition of Done completa: `npm test -- --runInBand`, `npm run test:e2e`, `npx tsc --noEmit` (0) e `npm run lint` passam

---

## Technical Specifications

### Data Model

#### Video

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK | Gerado pelo serviço antes do insert (a chave do storage depende dele) |
| channel_id | uuid | FK → channels.id, not null, `ON DELETE CASCADE` | Dono do vídeo |
| slug | varchar(11) | unique, not null | URL única, base62 (per `phase-03-videos/TD-06`) |
| title | varchar(100) | not null | |
| status | enum `videos_status_enum` | not null, default `'draft'`, values `draft`, `processing`, `ready`, `failed` | per `phase-03-videos/TD-08` |
| original_file_name | varchar(255) | not null | Usado no `Content-Disposition` do download |
| mime_type | varchar(100) | not null | Um de `ALLOWED_VIDEO_MIME_TYPES` |
| size_bytes | bigint | not null | Transformer → `number` (≤ 10 GiB cabe em `Number.MAX_SAFE_INTEGER`) |
| storage_key | varchar(255) | not null | `videos/{id}/original` |
| upload_id | varchar(255) | nullable | `UploadId` do multipart; `null` após concluir |
| thumbnail_key | varchar(255) | nullable | `videos/{id}/thumbnail.jpg` quando `ready` |
| duration_seconds | double precision | nullable | |
| width | integer | nullable | |
| height | integer | nullable | |
| metadata | jsonb | nullable | `{ format_name, bit_rate, video_codec, audio_codec, frame_rate }` |
| processing_error | text | nullable | Motivo quando `failed` |
| processed_at | timestamp | nullable | |
| created_at | timestamp | not null, auto-generated | |
| updated_at | timestamp | not null, auto-generated | |

**Relations:** Video → Channel (many-to-one); Channel → Video (one-to-many)
**Indexes:** `(slug)` — unique, `(channel_id)`

---

### API Contracts

#### POST /videos (SI-03.5)

**Request headers:** `Authorization: Bearer <access_token>`, `Content-Type: application/json`

**Request body:**
- title: string, required — 1 a 100 caracteres
- file_name: string, required — 1 a 255 caracteres
- content_type: string, required — `video/mp4` | `video/quicktime` | `video/webm` | `video/x-matroska`
- size_bytes: integer, required — 1 a `10737418240`

**Response 201:**
- video: `VideoResponse` (abaixo), `status: 'draft'`
- upload: `{ part_size: number, part_count: number, expires_at: string (ISO-8601), parts: [{ part_number: number, url: string }] }`

**Error responses:**
- 400 validation error
- 401: token ausente ou inválido
- 404 CHANNEL_NOT_FOUND: usuário sem canal

**`VideoResponse`:** `id`, `slug`, `channel_id`, `title`, `status`, `original_file_name`, `mime_type`, `size_bytes`, `duration_seconds | null`, `width | null`, `height | null`, `metadata | null`, `processing_error | null`, `processed_at | null`, `created_at`, `updated_at`, `stream_url | null`, `download_url | null`, `thumbnail_url | null` (caminhos da API, preenchidos só quando `ready`)

---

#### POST /videos/:slug/upload/parts (SI-03.5)

**Request headers:** `Authorization: Bearer <access_token>`

**Request body:**
- part_numbers: integer[], required — 1 a 10000 itens únicos, cada um entre 1 e `part_count`

**Response 200:** `{ expires_at, parts: [{ part_number, url }] }`

**Error responses:**
- 400 validation error / 400 INVALID_UPLOAD_PARTS: número de parte fora do intervalo
- 401
- 404 VIDEO_NOT_FOUND: slug inexistente ou de outro usuário
- 409 VIDEO_UPLOAD_NOT_PENDING: vídeo não está em `draft`

---

#### POST /videos/:slug/upload/complete (SI-03.6)

**Request headers:** `Authorization: Bearer <access_token>`

**Request body:**
- parts: `{ part_number: integer ≥ 1, etag: string não vazia }[]`, required, mínimo 1 item

**Response 202:** `VideoResponse` com `status: 'processing'`

**Error responses:**
- 400 validation error / 400 INVALID_UPLOAD_PARTS: storage recusou as partes
- 401
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_UPLOAD_NOT_PENDING
- 422 UPLOAD_SIZE_MISMATCH: tamanho final diferente de `size_bytes` (o vídeo fica `failed`)

---

#### GET /videos/:slug (SI-03.9)

**Request headers:** `Authorization: Bearer <access_token>` opcional (per `phase-03-videos/TD-10`)

**Response 200:** `VideoResponse`

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente, ou vídeo não `ready` e o solicitante não é o dono

---

#### GET /videos/:slug/stream · GET /videos/:slug/download · GET /videos/:slug/thumbnail (SI-03.9)

**Response 302:** `Location` = URL pré-assinada do storage, válida por `S3_PRESIGNED_URL_EXPIRATION_SECONDS`. O storage responde `Range` com `206 Partial Content`. `stream`/`thumbnail` usam `inline`; `download` usa `attachment; filename="<original_file_name>"` (per `phase-03-videos/TD-07`)

**Error responses:**
- 404 VIDEO_NOT_FOUND: slug inexistente ou vídeo não `ready`

---

#### Validation Rules — Videos

| Field | Rule | Error message |
|-------|------|---------------|
| title | string, 1..100 | title must be shorter than or equal to 100 characters |
| file_name | string, 1..255 | file_name must be shorter than or equal to 255 characters |
| content_type | um dos MIME aceitos | content_type must be one of the following values: ... |
| size_bytes | inteiro, 1..10737418240 | size_bytes must not be greater than 10737418240 |
| part_numbers | array de inteiros únicos ≥ 1 | part_numbers's elements must be unique |
| parts[].etag | string não vazia | etag should not be empty |

---

### Authorization Matrix

| Endpoint | Public | Authenticated | Owner only | Notes |
|----------|--------|---------------|------------|-------|
| POST /videos | | ✓ | | O vídeo pertence ao canal do usuário do token |
| POST /videos/:slug/upload/parts | | ✓ | ✓ | Não-dono recebe `404` (não revela existência) |
| POST /videos/:slug/upload/complete | | ✓ | ✓ | Não-dono recebe `404` |
| GET /videos/:slug | ✓ | opcional | | Dono vê qualquer status; demais só `ready` |
| GET /videos/:slug/stream | ✓ | | | Só `ready` |
| GET /videos/:slug/download | ✓ | | | Só `ready` |
| GET /videos/:slug/thumbnail | ✓ | | | Só `ready` |

---

### Error Catalog

Formato herdado da Fase 02: `{ statusCode, error, message }`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| VIDEO_NOT_FOUND | 404 | Video not found | Slug inexistente; vídeo de outro usuário nas rotas de dono; vídeo não `ready` nas rotas públicas |
| CHANNEL_NOT_FOUND | 404 | Channel not found for the current user | `POST /videos` de usuário sem canal |
| VIDEO_UPLOAD_NOT_PENDING | 409 | Video upload is not pending | `parts`/`complete` em vídeo que não está em `draft` |
| INVALID_UPLOAD_PARTS | 400 | Upload parts are invalid or incomplete | Número de parte fora do intervalo; storage recusa ETags/partes |
| UPLOAD_SIZE_MISMATCH | 422 | Uploaded file size does not match the declared size | Tamanho final ≠ `size_bytes` ou > 10 GiB |

---

### Events/Messages

#### video.process

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService.completeUpload` (per `phase-03-videos/TD-01`)
**Consumer:** `VideoProcessingProcessor` no container `video-worker` (per `phase-03-videos/TD-04`)
**Trigger:** upload concluído e tamanho conferido; vídeo passa a `processing`
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-08`) — fila `video-processing`, `jobId = video-process-{videoId}` (deduplica), 3 tentativas com backoff exponencial a partir de 5 s; o consumidor é idempotente (só processa vídeos em `processing`); falha definitiva grava `status = failed` e `processing_error`

---

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
├── SI-03.3
├── SI-03.4
└── SI-03.7

SI-03.2 + SI-03.3
└── SI-03.5
    └── SI-03.6 (+ SI-03.4)
        └── SI-03.8 (+ SI-03.7)
            └── SI-03.9
                └── SI-03.10
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3, SI-03.4, SI-03.7 (paralelizáveis) → SI-03.5 → SI-03.6 → SI-03.8 → SI-03.9 → SI-03.10

## Deliverables

- [ ] MinIO (`pgsty/minio`), Redis e `video-worker` subindo via `docker compose up -d` junto com a API
- [ ] Tabela `videos` ligada ao canal, criada por migration
- [ ] Pré-cadastro do vídeo como `draft` em `POST /videos`, com URL única (slug base62 de 11 caracteres)
- [ ] Upload de até 10 GiB direto para o storage via multipart com URLs pré-assinadas (a API nunca recebe os bytes)
- [ ] Conclusão do upload com conferência de tamanho e publicação do job `video.process`
- [ ] Worker FFmpeg separado: duração, metadados e thumbnail; `ready` ou `failed` com motivo
- [ ] Streaming (`302` → storage com `206 Partial Content`), download (`attachment`) e thumbnail
- [ ] Ciclo `draft → processing → ready | failed` refletido no banco
- [ ] `openapi.json` regenerado com os endpoints de vídeo
- [ ] `CLAUDE.md` (raiz e `nestjs-project/`) com a seção de vídeos
- [ ] All SI tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation check passes (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
