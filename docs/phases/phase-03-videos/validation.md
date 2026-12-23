---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 3
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-23T13:21:00+00:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-23T13:17:11+00:00"
issues:
  - id: DG-1
    category: dependency_gap
    summary: "Phase 02 baseline does not satisfy the Definition of Done (lint errors, non-rerunnable migration test, dev behind main)"
    status: open
  - id: AMB-1
    category: ambiguity
    summary: "Who may stream/download a video and which statuses are reachable publicly is not stated"
    status: open
  - id: MD-1
    category: missing_decision
    summary: "No TD defines how the owner reads a video that is not ready (draft/processing/failed) while public routes stay anonymous"
    status: open
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1 — Access rules for stream/download.** The capabilities say "Reprodução via streaming" and "Download do vídeo pelo usuário" without saying whether "usuário" means the owner, any authenticated user or an anonymous visitor, nor which statuses are reachable. TD-07 describes the delivery mechanism (302 → presigned URL) but not the access rule. Fase 05 ("Acesso anônimo à visualização de vídeos", "Botão de download do vídeo") suggests anonymous access, but that is a neighbor phase. Without a rule, the Authorization Matrix cannot be written.

### Missing Decisions

- **MD-1 — Owner view of non-ready videos.** After `POST /videos/:slug/upload/complete` the client needs to follow the status (`processing → ready | failed`). Public routes are anonymous (`@Public()`), and the inherited `JwtAuthGuard` returns early on public routes without reading the token, so a public `GET /videos/:slug` cannot recognize the owner. No TD decides between optional authentication on public routes, a separate owner-only endpoint, or another approach. This is a strategic choice (it touches the inherited guard from phase-02-auth/TD-02) — run `/research` for it.

### Dependency Gaps

- **DG-1 — Prior phase not at Definition of Done.** On a fresh clone: `dev` is 41 commits behind `main` (Fase 02 backend/frontend only on `main`); `npm run lint` reports 150 errors in Fase 01/02 files; `src/database/migrations.integration-spec.ts` fails when re-run on a migrated database (`type "verification_tokens_type_enum" already exists`), which leaves the schema half-reverted and breaks the suites after it. Phase 03's DoD requires the full suite and lint to pass, so this must be fixed before implementation — outside this phase's feature scope.

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
