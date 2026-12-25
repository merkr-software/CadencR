---
description: Where provider-specific code goes (Claude, Codex, OpenCode, ACP)
paths:
  - "packages/agent-api/src/**"
  - "packages/acp/src/**"
  - "packages/acp-runtime/src/**"
  - "packages/process/src/**"
  - "packages/claude-code/src/**"
  - "packages/codex/src/**"
  - "packages/opencode/src/**"
  - "packages/service/src/**"
  - "packages/base/src/**"
  - "packages/git/src/**"
  - "packages/desktop/src/**"
  - "packages/*-sdk-rs/src/**"
---

Cadencr is provider-neutral. When a provider needs special handling, put it in that provider's own file or folder instead of adding a conditional to shared code. `pnpm check:provider-boundaries` (part of `pnpm lint`) scans the service, its base and git crates, the agent API and desktop sources for provider-specific code, and the Rust crates for dependencies that cross these layers.

| Code | Holds |
| --- | --- |
| `packages/agent-api/` | Runtime contracts and shared defaults. It does not depend on the service, the database, HTTP errors or a provider SDK: the owning adapter translates SDK errors |
| `packages/*-sdk-rs/` | Transport and protocol details only |
| `packages/claude-code/`, `packages/codex/`, `packages/opencode/` | Each adapter implements runtime behavior using the agent API and its own transport SDK |
| `packages/acp/` | Shared ACP client and adapter hooks, independent of the host and provider SDKs |
| `packages/acp-runtime/` | ACP sessions and lifecycle, independent of the host and provider SDKs. Only the service façade links this crate in production. Without host authorization the runtime must request permission. |
| `packages/process/` | Shared process observation and process group shutdown |
| `packages/base/` | Errors, database, migrations, settings files and helpers the service domains share. It knows no provider and depends on neither the host nor an adapter |
| `packages/git/` | The git domain: commands, worktrees, live status, forges, checkpoints, its routes and its state. It uses the base only |
| `cadencr-host` (`packages/host/`, sources in `packages/service/src/`) | Host integration, profile storage, process ownership, MCP trust checks, extensions, updates and relocation. The host owns the registry and validates installed descriptors. |
| `cadencr-service` | The only production crate that links the host and the standalone adapters |
| `packages/service/src/domain/agents/providers/` | The shared registry and provider-neutral resolution |
| Other service runtime, workflow and API code | Uses the unified adapter interface and provider-neutral types |
| Desktop components, hooks and stores | Use provider-neutral catalog/config data, with no hardcoded provider branches |

**Built-in providers** are added through the ordered `BUILTIN_PROVIDERS` factory table in `packages/service/src/assembly.rs`; registration order is user-visible. Shared code does not derive its own provider list: `provider_registry()` returns the process-wide `&'static ProviderRegistry`, and `runtime_adapter(id)` returns `Option<ProviderAdapterHandle>`, `None` for an unknown provider. The handle is owned, `'static` and dereferences to the adapter trait.

**Installed ACP providers** (`providers/installed/`) are data, not code: one `GenericAcpAdapter` parameterized by a descriptor.

- Nothing there branches on a provider id. A descriptor does not declare capabilities the ACP handshake owns (models, modes, permission maps, auth): those come from `initialize` / `session/new`.
- Once settings are initialized, the first `provider_registry()` lookup appends enabled descriptors from `<settings-dir>/providers/*.json` after the built-ins, which keep their ids. It uses local executables: no download, no hot reload.
- Refusals surface with a stable code at `GET /api/agents/installed-providers`. Descriptor format: `docs/PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md`.
