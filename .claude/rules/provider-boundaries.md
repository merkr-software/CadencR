---
description: Where provider-specific code goes (Claude, Codex, OpenCode, ACP)
paths:
  - "packages/service/src/**"
  - "packages/desktop/src/**"
  - "packages/*-sdk-rs/src/**"
---

Cadencr is provider-neutral. When a provider needs special handling, put it in that provider's own file or folder instead of adding a conditional to shared code. `pnpm check:provider-boundaries` (part of `pnpm lint`) checks the service and desktop sources.

| Code | Holds |
| --- | --- |
| `packages/*-sdk-rs/` | Transport and protocol details only |
| `packages/service/src/domain/agents/<provider>/` (`claude_code/`, `codex/`, `opencode/`) | That provider's business logic |
| `packages/service/src/domain/agents/providers/` | The shared registry and provider-neutral resolution |
| Other service runtime, workflow and API code | Uses the unified adapter interface and provider-neutral types |
| Desktop components, hooks and stores | Use provider-neutral catalog/config data, with no hardcoded provider branches |

**Built-in providers** are added through the ordered `BUILTIN_PROVIDERS` factory table in `packages/service/src/domain/agents/providers/registry.rs`; registration order is user-visible. Shared code does not derive its own provider list: `provider_registry()` returns the process-wide `&'static ProviderRegistry`, and `runtime_adapter(id)` returns `Option<ProviderAdapterHandle>`, `None` for an unknown provider. The handle is owned, `'static` and dereferences to the adapter trait.

**Installed ACP providers** (`providers/installed/`) are data, not code: one `GenericAcpAdapter` parameterized by a descriptor.

- Nothing there branches on a provider id. A descriptor does not declare capabilities the ACP handshake owns (models, modes, permission maps, auth): those come from `initialize` / `session/new`.
- `ProviderRegistry::startup()` appends enabled descriptors from `<settings-dir>/providers/*.json` after the built-ins, which keep their ids. It uses local executables: no download, no hot reload.
- Refusals surface with a stable code at `GET /api/agents/installed-providers`. Descriptor format: `docs/PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md`.
