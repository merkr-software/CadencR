---
paths:
  - "packages/agent-api/src/**"
  - "packages/codex/src/**"
  - "packages/service/src/**"
  - "packages/desktop/src/**"
  - "packages/*-sdk-rs/src/**"
---

Cadencr is provider-neutral by design — don't scatter provider-specific logic across shared codepaths.

- `packages/agent-api/` holds runtime contracts and shared defaults. Keep the service, database, HTTP errors and provider SDKs out of its dependencies. Translate SDK errors in the owning adapter.
- `packages/*-sdk-rs/` crates carry transport and protocol details only.
- Codex runtime behavior belongs in `packages/codex/`, which depends on the agent API and its transport SDK. Keep profile storage, process ownership, MCP trust checks, extensions, updates and relocation in `cadencr-host`. The service façade is the only production crate that links the host and Codex. Other built-in adapters live in `packages/service/src/domain/agents/<provider>/`. `packages/service/src/domain/agents/providers/` holds the shared registry and provider-neutral resolution, not per-provider behavior.
- Shared backend runtime, workflow, and API code consumes the unified adapter interface and provider-neutral types.
- Shared frontend components, hooks, and stores consume provider-neutral catalog/config data — no hardcoded provider branches.
- Built-in providers are registered at runtime through `providers/registry.rs`; shared code resolves adapters via `provider_registry()` / `runtime_adapter()` and must not re-derive a provider list.
- Installed ACP providers (`providers/installed/`) are data, not code: one `GenericAcpAdapter` parameterized by a descriptor. Nothing there may branch on a provider id, and a descriptor may not declare capabilities the ACP handshake owns (models, modes, permission maps, auth) — those come from `initialize` / `session/new`.

When a provider needs special handling, extract it into a dedicated provider file or folder rather than adding another conditional to generic code.

Add built-ins through the ordered `BUILTIN_PROVIDERS` factory table in `packages/service/src/assembly.rs`. Registration order is user-visible. `provider_registry()` returns the process registry and `runtime_adapter()` returns a `ProviderAdapterHandle` (owned, `'static`, dereferencing to the trait).

After settings initialization, the first `provider_registry()` lookup appends enabled ACP descriptors from `<settings-dir>/providers/*.json`, backed by `GenericAcpAdapter`. That startup scan uses local executables and does not download providers or hot-reload descriptors. Built-ins register first and keep their ids; refusals surface with a stable code at `GET /api/agents/installed-providers`. See `docs/PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md` for the descriptor format.
