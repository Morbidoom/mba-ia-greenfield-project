# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/10 completed

### SI-03.1 — Dependências, namespaces de configuração e infraestrutura no Compose
- **Status:** completed
- **Tests:** 8/8 passing (env.validation.integration-spec.ts: 4 new storage/queue cases + 4 existing); full suite 148 unit/integration + 52 e2e green
- **Observations:** Libraries were already installed during /plan-resolve (package.json/package-lock committed there). The `video-worker` Compose service was moved to SI-03.8 in the plan before implementation, because its entrypoint (`src/worker.ts`) only exists there. `nestjs-api` now has `image: streamtube-nestjs-dev` so the worker service (SI-03.8) reuses the same built image instead of building it twice.

### SI-03.2 — StorageModule (adaptador S3)
- **Status:** completed
- **Tests:** 6/6 passing (storage.service.integration-spec.ts — real MinIO: bucket bootstrap, two-part presigned upload with out-of-order completion, `InvalidPart` on a bad ETag, `206` range read, `Content-Disposition` override, delete)
- **Observations:** The Jest setupFile `src/test/jest-env.ts` (planned in SI-03.10) was brought forward: this SI's tests already follow presigned URLs from inside the `nestjs-api` container, where `localhost:9000` (the host-facing endpoint) is unreachable. It also isolates tests in their own bucket (`streamtube-videos-test`) and queue prefix (`streamtube-test`). Host-side sanity check: a URL signed for `http://localhost:9000` uploaded and served a `206` range from the host, with the CORS header present. Added `storage.types.ts` (types shared by service and callers) besides the planned files.

### SI-03.3 — Entidade `Video` e migration
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.4 — QueueModule e contrato do job de processamento
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.5 — Pré-cadastro do vídeo e handshake do upload
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.6 — Conclusão do upload e enfileiramento do processamento
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.7 — Adaptador FFmpeg (ffprobe e extração de frame)
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.8 — Worker: serviço de processamento, processor e entrypoint
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.9 — Leitura, streaming, download e thumbnail
- **Status:** pending
- **Tests:** —
- **Observations:** —

### SI-03.10 — Fluxo ponta a ponta, OpenAPI e documentação de IA
- **Status:** pending
- **Tests:** —
- **Observations:** —
