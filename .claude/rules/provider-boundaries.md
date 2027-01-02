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
  - "packages/agents/src/**"
  - "packages/projects/src/**"
  - "packages/conversations/src/**"
  - "packages/mesh/src/**"
  - "packages/plugins/src/**"
  - "packages/schedules/src/**"
  - "packages/editor/src/**"
  - "packages/terminal/src/**"
  - "packages/mcp/src/**"
  - "packages/desktop/src/**"
  - "packages/*-sdk-rs/src/**"
---

Cadencr is provider-neutral. When a provider needs special handling, put it in that provider's own file or folder instead of adding a conditional to shared code. `pnpm check:provider-boundaries` (part of `pnpm lint`) scans the service, its base, git, agents, projects, conversations, plugins, mesh, schedules, editor, terminal and mcp crates, the agent API and desktop sources for provider-specific code, and the Rust crates for dependencies that cross these layers.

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
| `packages/agents/` | The agents domain: host integration of each provider, registry, profile storage, process ownership, trust of CadencR's own MCP servers, extensions, updates, relocation, history imports, sub-agents, its routes and its state. It validates installed descriptors, uses the base, `git` (the worktrees a conversation to import may have run in) and the ACP client, and depends on no adapter: only its unit tests link them |
| `packages/projects/` | The projects domain: projects, conversations as records and folders, worktree preparation, layouts, custom actions, search, its routes and its state. It uses the base, `git` and `agents`, and asks the rest of the service through `ProjectsHost`. It depends on no adapter: only its unit tests link them |
| `packages/conversations/` | The conversations domain: an agent's turn from prompt to result, transcripts, live status, questions and permissions, the prompt queue, goals, visuals, usage counts and the resume after a restart, its routes and its state. It uses the four crates above and asks the rest of the service through `ConversationsHost`. It depends on no adapter: only its unit tests link them |
| `packages/plugins/` | The plugins domain: the marketplace, custom tabs and pages, themes, and plugins of several parts, their routes and their state. It uses the five crates above and asks the rest of the service for nothing. It depends on no adapter: only its unit tests link them |
| `packages/mesh/` | The mesh domain: this machine among the others, pairing, sync, revocations, launches queued for another machine, placement, and the listener and tokens of remote devices, its routes and its state. It uses the crates above except `plugins`, and asks the rest of the service through `MeshHost`. It depends on no adapter |
| `packages/schedules/` | The schedules domain: work started later without the user in front, the usage limits that pause conversations until their reset, and the pull requests whose CI an agent looks after, its routes and its state. It uses the crates above except `plugins`. It has no host trait of its own: a run reaches the rest of the service through the contexts of `projects`, `conversations` and `mesh`. It depends on no adapter: only its unit tests link them |
| `packages/editor/` | The editor domain: the files of a project (reads, writes, searches, tree, previews, formatting, watching) and the language servers, its routes and its state. It uses `base`, `agents`, `projects` and `plugins`, and asks the rest of the service for nothing. It depends on no adapter |
| `packages/terminal/` | The terminal domain: what a conversation runs next to its agent (terminals, the built-in Neovim, the ports its processes listen on, the CPU and memory they use), its routes and its state. It uses the crates above except `mesh` and `schedules`, and asks the rest of the service for nothing. It depends on no adapter |
| `packages/mcp/` | The MCP domain: the servers Cadencr gives its agents (project, workspace, browser), as the `mcp-serve` subprocess an agent launches and as the routes of the service its tools call, with the replies, gates and merges one session follows for another, its routes and its state. It uses the crates above except `plugins`, `editor` and `terminal`, and asks the rest of the service for nothing. It depends on no adapter |
| `cadencr-host` (`packages/host/`, sources in `packages/service/src/`) | The HTTP and WebSocket server, with maintenance, push notifications and telemetry. It re-exports the crates below under `crate::domain` |
| `cadencr-service` | The only production crate that links the host and the standalone adapters, in `packages/service/src/assembly/` |
| `packages/agents/src/providers/` | The shared registry and provider-neutral resolution |
| Other service runtime, workflow and API code | Uses the unified adapter interface and provider-neutral types |
| Desktop components, hooks and stores | Use provider-neutral catalog/config data, with no hardcoded provider branches |

**Built-in providers** are added through the ordered `BUILTIN_PROVIDERS` factory table in `packages/service/src/assembly/mod.rs`; registration order is user-visible. Shared code does not derive its own provider list: `provider_registry()` returns the process-wide `&'static ProviderRegistry`, and `runtime_adapter(id)` returns `Option<ProviderAdapterHandle>`, `None` for an unknown provider. The handle is owned, `'static` and dereferences to the adapter trait.

**Installed ACP providers** (`providers/installed/`) are data, not code: one `GenericAcpAdapter` parameterized by a descriptor.

- Nothing there branches on a provider id. A descriptor does not declare capabilities the ACP handshake owns (models, modes, permission maps, auth): those come from `initialize` / `session/new`.
- Once settings are initialized, the first `provider_registry()` lookup appends enabled descriptors from `<settings-dir>/providers/*.json` after the built-ins, which keep their ids. It uses local executables: no download, no hot reload.
- Refusals surface with a stable code at `GET /api/agents/installed-providers`. Descriptor format: `docs/PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md`.
