---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-23T12:47:55+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-23T13:32:02+00:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-23T13:32:32+00:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-23T12:48:32+00:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-23T12:48:32+00:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-23T12:48:32+00:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-23T12:48:32+00:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição das informações do vídeo, categorias, visibilidade (público/unlisted), fluxo rascunho → publicação e painel do canal (Fase 04); player, página de visualização, contagem de views e acesso anônimo à página (Fase 05); qualquer interface de vídeo no `next-frontend/`.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — a interface de vídeo não faz parte desta fase; os contratos cross-layer (TD-02, TD-06, TD-07) ficam documentados no OpenAPI exportado para consumo posterior.

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (vídeos pertencem ao canal criado no cadastro; endpoints de escrita exigem o JWT da Fase 02).

**Neighbors (for boundary detection only):** Fase 02 (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ on Redis) | @nestjs/bullmq@^11.0.5, bullmq@^6.9.1, ioredis@^5.11.1 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Cross-layer | Upload Strategy for Files up to 10GB | decided | A (S3 multipart upload with presigned part URLs) | @aws-sdk/client-s3@^3.1196.0, @aws-sdk/s3-request-presigner@^3.1196.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Object Storage Usage — Client Library, Buckets and Keys | decided | A (AWS SDK v3, single private bucket, `videos/{videoId}/...` keys, internal + public endpoints) | @aws-sdk/client-s3@^3.1196.0, @aws-sdk/s3-request-presigner@^3.1196.0 |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Video Worker Runtime | decided | A (separate `video-worker` Compose service, NestJS standalone context, same codebase/image) | @nestjs/bullmq@^11.0.5 |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Metadata Extraction and Thumbnail Generation | decided | A (direct `ffprobe`/`ffmpeg` over presigned GET URL) | — (system `ffmpeg`) |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Video URL Strategy | decided | A (11-char base62 random slug, unique index + retry) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Cross-layer | Streaming and Download Delivery | decided | A (302 redirect to presigned GET URL; storage serves `206 Partial Content`) | @aws-sdk/s3-request-presigner@^3.1196.0 |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle and Failure Handling | decided | A (`draft → processing → ready \| failed`, 3 attempts with exponential backoff, idempotent processor) | bullmq@^6.9.1 |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Repo-wide | Local S3-compatible Storage Image | decided | A (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`) | — (image) |
| phase-03-videos/TD-10 | technical-decisions-phase-03-videos.md | Backend | Owner Access to Videos That Are Not Ready | decided | A (optional authentication on `@Public()` routes) | — |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-03, phase-03-videos/TD-09 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-02, phase-03-videos/TD-08, phase-03-videos/TD-10 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-05, phase-03-videos/TD-08, phase-03-videos/TD-10 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** Option A (BullMQ on Redis) — official NestJS integration, retries/backoff/deduplication out of the box, and a dedicated, lightweight queue container that satisfies the architecture's "Message Queue" box without overloading PostgreSQL.

**Libraries:** `@nestjs/bullmq@^11.0.5`, `bullmq@^6.9.1`, `ioredis@^5.11.1`

**Revisions:** 2026-12-23 — `@nestjs/bullmq@12` is ESM-only; pinned to the CommonJS 11.x line; `ioredis` added as BullMQ 6's Redis client.

### phase-03-videos/TD-02

**Recommendation:** Option A (presigned multipart, direct to storage) — the only option where the API never carries the file, which is exactly the non-functional requirement; it maps 1:1 to S3 so production needs no code change. Limits: max `10737418240` bytes, part size `67108864` bytes, MIME types `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`, part URLs expire in `3600` s and can be re-signed.

**Libraries:** `@aws-sdk/client-s3@^3.1196.0`, `@aws-sdk/s3-request-presigner@^3.1196.0`

### phase-03-videos/TD-03

**Recommendation:** Option A — the vendor-neutral S3 SDK keeps the "MinIO in dev, S3 in prod" promise of the architecture, and a single private bucket with `videos/{videoId}/...` keys is the simplest layout that cannot collide. Env keys: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`.

**Libraries:** `@aws-sdk/client-s3@^3.1196.0`, `@aws-sdk/s3-request-presigner@^3.1196.0`

### phase-03-videos/TD-04

**Recommendation:** Option A — a standalone NestJS context in its own container gives real isolation and independent scaling while keeping dependency injection and all project conventions.

**Libraries:** `@nestjs/bullmq@^11.0.5`

### phase-03-videos/TD-05

**Recommendation:** Option A — direct binaries over a presigned URL avoid both an unmaintained dependency and multi-gigabyte temp files. Thumbnail at 10% of duration, JPEG ≤1280 px wide, key `videos/{videoId}/thumbnail.jpg`; metadata `duration_seconds`, `width`, `height`, `metadata.{format_name, bit_rate, video_codec, audio_codec, frame_rate}`.

**Libraries:** — (system `ffmpeg`)

### phase-03-videos/TD-06

**Recommendation:** Option A — short, stable and non-enumerable; the retry-on-unique-violation pattern already exists in the project (`ChannelsService`).

**Libraries:** —

### phase-03-videos/TD-07

**Recommendation:** Option A — keeps access control in the API and the byte transfer (with native range support) in the storage, exactly as the architecture diagram draws it. Presigned GET URLs expire in `3600` s; download uses `attachment` disposition with the original file name.

**Revisions:** 2026-12-23 — stream, download and thumbnail are `@Public()` and serve only `ready` videos; anything else answers `404 VIDEO_NOT_FOUND` (resolves AMB-1).

**Libraries:** `@aws-sdk/s3-request-presigner@^3.1196.0`

### phase-03-videos/TD-08

**Recommendation:** Option A — exactly the cycle the plan describes, with explicit retry and terminal-failure semantics. 3 attempts, exponential backoff from 5 s, `jobId = video-process-{videoId}` (revised: BullMQ rejects `:` in custom ids), non-video input → `UnrecoverableError`.

**Libraries:** `bullmq@^6.9.1`

### phase-03-videos/TD-09

**Recommendation:** Option A — the least-surprise replacement: it is still MinIO for configuration and the S3 API, so nothing else in the plan changes.

**Libraries:** — (image)

### phase-03-videos/TD-10

**Recommendation:** Option A — one resource, one URL; the guard change is additive and keeps every existing behavior (public routes never answer `401`; a valid Bearer token on a public route only attaches `request.user`).

**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, zero custom wiring, native string-to-number coercion.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — Clear file boundaries per domain, typed injection via `ConfigType<typeof xxxConfig>`, natural scalability.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** Custom guards with `@nestjs/jwt` (decided B) — the global `JwtAuthGuard` protects every endpoint by default; public routes opt out with `@Public()`.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — DTO validation through the global `ValidationPipe`.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — services throw `DomainException` subclasses; the filter returns `{ statusCode, error, message }`.

**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** Option A (`@nestjs/swagger` + CLI plugin) — controllers document operations; request DTOs rely on the plugin; response DTOs use explicit `@ApiProperty`.

**Libraries:** `@nestjs/swagger@^11.x`

### openapi-docs-nestjs/TD-02

**Recommendation:** Option C (runtime UI + exported `openapi.json`) — `nestjs-project/openapi.json` is the contract consumed by the frontend and must be regenerated when endpoints change.

**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`; every new env variable is added to the Joi schema in `src/config/env.validation.ts` and to `.env.example`. _(from phase 01)_
- Database access goes through `TypeOrmModule.forRootAsync` with `autoLoadEntities: true`, `synchronize: false`; schema changes only through generated migrations. _(from phase 01)_
- Every endpoint is protected by the global `JwtAuthGuard` (`APP_GUARD`); public routes use `@Public()`; `@CurrentUser()` exposes the `JwtPayload { sub, email }`. _(from phase 02)_
- Services throw `DomainException` subclasses (never HTTP exceptions); the global `DomainExceptionFilter` renders `{ statusCode, error, message }`; validation errors render `error: "VALIDATION_ERROR"`. _(from phase 02)_
- `JwtAuthGuard` is extended (not replaced) by phase-03-videos/TD-10: on `@Public()` routes a valid Bearer token attaches `request.user`; missing/invalid tokens are still ignored. _(revision of phase 02 behavior, additive)_
- Each user owns exactly one `Channel` (1:1, `channels.user_id` unique), created at registration. _(from phase 02)_
- Every controller is documented with `@ApiTags`, `@ApiOperation`, `@ApiResponse` per status (errors reference `ApiErrorEnvelope`), and `@ApiBearerAuth('access-token')` on protected handlers; `openapi.json` is regenerated with `npm run openapi:export`. _(from openapi-docs-nestjs)_
- Tests follow the suffix contract `*.spec.ts` (unit, all mocked) / `*.integration-spec.ts` (real services) / `*.e2e-spec.ts` (supertest) and run with `--runInBand` inside the `nestjs-api` container. _(from phase 02)_

## Inherited Deferred Capabilities

| Capability | From | Status |
|------------|------|--------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | phase-02-auth | delivered later by slice `phase-02-auth-frontend` — informational only |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Reprodução via streaming (sem necessidade de download completo) | non-ui | A fase entrega o endpoint de streaming (range/206); o player é da Fase 05. | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | non-ui | A fase entrega o endpoint de download; o botão de download é da Fase 05. | phase-03-videos/TD-07 |

## Testing Requirements

Refer to the `testing-guide-nestjs-project` Skill for layer requirements per artifact type in `nestjs-project/`. Phase 03 introduces infrastructure adapters (object storage, queue, FFmpeg) — per the challenge, these are exercised against the real Compose services (MinIO, Redis, FFmpeg binaries) in integration and E2E tests, not mocked. Unit tests cover pure logic (slug generation, ffprobe output parsing, thumbnail timestamp, service branch logic with mocked collaborators). Specific layer coverage by SI is recorded in `progress.md`.
