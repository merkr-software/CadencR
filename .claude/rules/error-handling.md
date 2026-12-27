---
description: Surfacing errors to the user, and dropping a `Result` on purpose
paths:
  - "**/*.rs"
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.mts"
  - "**/*.mjs"
  - "**/*.cjs"
  - "**/*.js"
---

Surface every error to the user: a toast or inline message on the frontend, a meaningful error response on the backend. An empty catch block or a log line alone does not count as handling.

In the Rust service, `clippy::let_underscore_must_use` and `clippy::unused_result_ok` are denied outside tests (`packages/service/src/host.rs` and `lib.rs`, `packages/base`, `packages/git`, `packages/agents`, `packages/projects`, `packages/conversations`, `packages/mesh`, `packages/plugins`, `packages/schedules`, `packages/editor`, `packages/terminal`, `packages/mcp`, `packages/agent-api`, `packages/codex`), so `let _ = fallible();` and a bare `fallible().ok();` fail Clippy. To drop a result on purpose, use a named helper from `shared::discard` (`cadencr_agent_api::discard` in the agent API and Codex crates), or `#[expect(clippy::let_underscore_must_use, reason = "...")]` with the reason:

| Helper | For |
| --- | --- |
| `ignore_closed()` / `send_ignore_closed()` | a send whose receiver hung up |
| `keep_first()` | a `OnceLock` set once |
| `cleanup()` | best-effort teardown |

Clippy does not flag an error that a later expression swallows: `.ok()` whose `Option` is used, `unwrap_or_default()`, `if let Ok`. Treat "not found" as empty only for a real `NotFound`, and return or report every other error.
