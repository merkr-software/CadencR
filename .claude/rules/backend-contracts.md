---
description: New endpoints, generated API client, error shape, WebSocket envelope, shared Rust helpers
paths:
  - "**/*.rs"
  - "packages/desktop/src/api/**"
  - "packages/desktop/src/stores/ws-*.ts"
  - "packages/desktop/src/lib/ws-*.ts"
---

- Before adding a backend helper, check `packages/service/src/shared/` (`git_cli`, `worktree_paths`, `slug`, `db`, `env_file`, …).
- The Cargo workspace denies `dead_code`, `unused_imports` and `unused_variables`, so scaffolding for later does not build.
- The service uses runtime `sqlx::query(...)`, not `query!`/`query_as!`. Builds need neither `DATABASE_URL` nor a `.sqlx/` directory.
- Handlers return `AppError` (`packages/service/src/error.rs`), serialized as `{error, code, details?}` with a stable SCREAMING_SNAKE code; do not invent another error shape. `details` is optional structured data for the client, dropped from a 500. `sqlx::Error` converts automatically.
- Every WebSocket message uses `WsEnvelope { id, domain, action, ref, payload }` (`packages/service/src/domain/ws_session/protocol.rs`). Replies echo `ref`. Stream payloads carry a monotonic `seq`; the frontend detects gaps and resyncs (`packages/desktop/src/stores/ws-*.ts`).

A new Rust endpoint is complete when:

1. it is merged into `build_api_routes()` in `packages/service/src/api/mod.rs`;
2. it is registered in `paths(...)` / `components(schemas(...))` in `packages/service/src/api/openapi.rs`;
3. `pnpm --filter @cadencr/desktop run generate:api` has regenerated `packages/desktop/src/api/generated/index.ts`, and that file is part of the change.

Never edit the generated client by hand: hook-name overrides live in `packages/desktop/orval.transformer.cjs`. `packages/service/openapi.json` is derived and gitignored.
