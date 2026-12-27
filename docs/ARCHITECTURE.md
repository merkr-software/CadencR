# Cadencr architecture

The React renderer presents the workspace. Electron main owns native windows
and desktop privileges. The Rust service runs agents and owns durable session
state, so a paired browser can use the same conversations without Electron.

## Where to start

- **Trace a prompt** from the composer through routing, capabilities, streaming
  and persistence in [Prompt flow](./PROMPT_FLOW.md).
- **Debug Stop, quit or restart** in [Session lifecycle](./SESSION_LIFECYCLE.md).
  For branching a saved conversation, see [Rewind and fork](./REWIND_AND_FORK.md).
- **Investigate stale status or a missing message** with [Desktop WebSockets](./DESKTOP_WEBSOCKETS.md)
  and [ADR 0002 on the single writer for session state](./adr/0002-frontend-session-state-single-writer.md).
- **Change conversation navigation** in [ConversationLayer](../packages/desktop/src/components/app-stage/ConversationLayer.tsx)
  and [WorkspacePool](../packages/desktop/src/components/workspace-pool/WorkspacePool.tsx).
  [ADR 0003](./adr/0003-conversation-workspaces-stay-mounted.md) explains why a hidden workspace can still receive events.
- **Add an endpoint or trace a socket** in [Service contracts](#service-contracts).
- **Integrate a provider, plugin or tab** using the [package map](#package-map).

## Processes and communication

Arrows point from the launcher or caller to its target. The service sends
events back to connected clients over WebSockets.

```mermaid
flowchart TD
    UI["Desktop renderer"] -->|preload IPC| Main["Electron main"]
    Main -->|packaged sidecar| Service["cadencr-service"]
    UI -->|loopback HTTP and WS| Service
    Browser["Paired browser"] -->|remote HTTP and WS| Service
    Service -->|provider stdio| Agent["Agent process"]
    Agent -->|MCP over stdio| MCP["cadencr-service mcp-serve"]
    MCP -->|control HTTP| Service
    MCP -->|read only| DB[("SQLite")]
    Service -->|read and write| DB
    Service -->|read and write| Settings["JSON settings"]
```

- **Launch.** [Electron main](../packages/desktop/electron/main/index.ts) creates
  the window and uses [`createPackagedService`](../packages/desktop/electron/main/packaged-service.ts)
  to supervise the packaged service. In development a [watcher](../scripts/service-dev-watch.mjs)
  runs the service separately. [`cadencr serve`](../packages/cli/src/app/serve.rs)
  starts it headlessly.
- **Desktop.** [Preload](../packages/desktop/electron/preload/index.ts) exposes
  `window.cadencr` for native operations. The renderer connects to the service
  directly. [`installServiceTransport`](../packages/desktop/electron/main/service-transport.ts)
  adds the launch credential to eligible requests from the trusted frame.
- **Remote.** A browser can load the built renderer and exchange a pairing code
  at `POST /api/remote/pair` before it has a device token. The token protects
  the shared API and `/ws`. [Code issuance and device revocation](../packages/mesh/src/remote/routes.rs)
  stay on loopback. See [security boundaries](./SECURITY.md).
- **Storage.** [`run_server`](../packages/service/src/startup.rs) locks the database,
  runs [migrations](../packages/base/src/shared/migrate/mod.rs) and builds
  [`AppState`](../packages/service/src/app_state.rs). [Session history](../packages/conversations/src/sessions/repository/)
  lives in SQLite. [Workspace and project settings](../packages/base/src/settings_store/mod.rs)
  live in JSON files.
- **Agent tools.** The agent launches a separate [MCP server](../packages/mcp/src/stdio.rs)
  for Cadencr tools. It reads SQLite directly and sends mutations through
  [`/internal/mcp/*`](../packages/mcp/src/control.rs).
  Browser automation also uses Electron's [browser bridge](../packages/desktop/electron/main/browser-bridge-server.ts).

## Service contracts

### HTTP

Start in the owning domain (for example, [project routes](../packages/projects/src/projects/routes.rs)).
Choose the audience in the [router](../packages/service/src/api/mod.rs).
`build_router` and `build_remote_router` both include `build_api_routes`.
Register paths and schemas in [`ApiDoc`](../packages/service/src/api/openapi.rs)
and follow the [generation instructions](../.claude/rules/backend-contracts.md)
to update the [desktop client](../packages/desktop/src/api/generated/index.ts).
Its Axios transport is [`customInstance`](../packages/desktop/src/api/client.ts).

### WebSocket

[`mountSessionApplication`](../packages/desktop/src/lib/session-integration.ts)
wires up session effects before React mounts. The [app connection](../packages/desktop/src/stores/session-status-connection.ts)
and [per-conversation connections](../packages/desktop/src/stores/ws-session-connect.ts)
both reach [`ws_handler`](../packages/service/src/app_socket/mod.rs)
at `/ws`. Compare [`WsEnvelope`](../packages/base/src/shared/ws_envelope.rs)
with the [renderer codec](../packages/desktop/src/lib/ws-envelope.ts) when changing
commands or events. Terminal, Neovim and plugin tabs have [separate socket URLs](../packages/desktop/src/lib/ws-url.ts).

The auth middleware of [each listener](../packages/service/src/api/middleware/) checks an
upgrade before its handler runs, and hands it a
[`WsClient`](../packages/base/src/shared/ws_upgrade.rs): the handler accepts the socket
through it, without knowing tokens or devices, and a revoked device's sockets close at once.
`/ws` is the exception: it asks for the device, to announce it, and closes its socket itself.
A new socket route accepts its sockets through a `WsClient` and joins `is_known_ws_path`:
until then, the bearer check refuses browsers. The plugin socket checks its own grant.

## Package map

Check [Cargo](../Cargo.toml) and [pnpm](../pnpm-workspace.yaml) for workspace
membership. The [desktop](../packages/desktop/package.json) calls the
[service](../packages/service/Cargo.toml) across the process boundary.
The [CLI](../packages/cli/Cargo.toml) shares Rust libraries with the service.

A Rust crate has a role of its own: a domain, a provider (its adapter, transport SDK
or shared runtime), a library several programs link, or a contract with several
implementations. Faster builds alone do not justify a crate. Code with one caller and one
implementation is a module of its domain, called directly rather than through a trait and
a `linkme` slot.

The service is made of ten domains, over a common base and under the server that assembles
them. Each layer uses only itself and the layers to its left:

`base` → `git` → `agents` → `projects` → `conversations` → `plugins` → `mesh` →
`schedules` → `editor` → `terminal` → `mcp` → `server`

The first eleven are the crates [cadencr-base](../packages/base/src/lib.rs),
[cadencr-git](../packages/git/src/lib.rs), [cadencr-agents](../packages/agents/src/lib.rs),
[cadencr-projects](../packages/projects/src/lib.rs),
[cadencr-conversations](../packages/conversations/src/lib.rs),
[cadencr-plugins](../packages/plugins/src/lib.rs),
[cadencr-mesh](../packages/mesh/src/lib.rs),
[cadencr-schedules](../packages/schedules/src/lib.rs),
[cadencr-editor](../packages/editor/src/lib.rs),
[cadencr-terminal](../packages/terminal/src/lib.rs) and
[cadencr-mcp](../packages/mcp/src/lib.rs): cargo refuses a link from
them to a higher layer. The server is the crate [cadencr-host](../packages/host/Cargo.toml):
what no domain owns, and the only place that sees them all. Code that belongs to one domain
goes in that domain's crate. A new domain is a new crate, added to `SERVICE_LAYERS` in
[cargo-workspace.mjs](../scripts/cargo-workspace.mjs) at its place in this order.
When a lower layer needs something above it, the caller passes it in, or the lower layer
exposes a hook that the server fills: [ProjectsHost](../packages/projects/src/host.rs),
[ConversationsHost](../packages/conversations/src/host.rs) and
[MeshHost](../packages/mesh/src/host.rs) are what `projects`, `conversations` and `mesh`
ask of the domains above them. `schedules` has no such trait: a run goes through the
contexts of these three. `editor`, `terminal` and `mcp` ask nothing of the layers
above them. `git` runs worktree commands; `projects` decides when to create, prepare or
remove a worktree.

- **Paths.** The CLI and service use [app-paths-rs](../packages/app-paths-rs/)
  for macOS and Linux locations. Keep [Electron's path resolver](../packages/desktop/electron/main/app-paths.ts) in sync.
- **Service assembly.** Electron starts a single `cadencr-service` sidecar.
  Its [library](../packages/service/src/lib.rs) re-exports the
  [host](../packages/host/Cargo.toml) and links the [ordered provider table](../packages/service/src/assembly/mod.rs).
  From [host.rs](../packages/service/src/host.rs), the host compiles the HTTP routers, the app socket,
  `AppState`, startup, shutdown, maintenance, push notifications and telemetry, and re-exports every
  other domain from its crate. All of them stand on [cadencr-base](../packages/base/src/lib.rs):
  errors, database and migrations, settings files, and the helpers every domain shares. The base knows no
  domain and no provider. [cadencr-git](../packages/git/src/lib.rs) sits between the two, with its own
  routes and [state](../packages/git/src/state.rs), which `AppState` holds. So does
  [cadencr-agents](../packages/agents/src/lib.rs), with [AgentsState](../packages/agents/src/state.rs),
  [cadencr-projects](../packages/projects/src/lib.rs), with [ProjectsState](../packages/projects/src/state.rs),
  [cadencr-conversations](../packages/conversations/src/lib.rs), with [ConversationsState](../packages/conversations/src/state.rs),
  [cadencr-plugins](../packages/plugins/src/lib.rs), with [PluginsState](../packages/plugins/src/state.rs),
  [cadencr-mesh](../packages/mesh/src/lib.rs), with [MeshState](../packages/mesh/src/state.rs),
  [cadencr-schedules](../packages/schedules/src/lib.rs), with [SchedulesState](../packages/schedules/src/state.rs),
  [cadencr-editor](../packages/editor/src/lib.rs), with [EditorState](../packages/editor/src/state.rs),
  [cadencr-terminal](../packages/terminal/src/lib.rs), with [TerminalState](../packages/terminal/src/state.rs), and
  [cadencr-mcp](../packages/mcp/src/lib.rs), with [McpState](../packages/mcp/src/state.rs).
  The host, ACP runtime, Claude Code, Codex and OpenCode are independent production dependencies of the service. Unit tests of
  the host and of the agents, projects, conversations, plugins, schedules and mcp crates link the same assembly through development dependencies. Library clients use
  `cadencr_service` so the table is available even before settings initialization.
- **App and session sockets.** [app_socket](../packages/service/src/app_socket/mod.rs)
  upgrades a `/ws` socket, announces the remote device that opened it, and cuts it when that
  device is revoked. It answers the `app` subscriptions, which relay events of every domain,
  and hands the other commands to [conversations](../packages/conversations/src/ws_session/handler/dispatch.rs).
  It runs on their [socket pump](../packages/conversations/src/ws_session/handler/transport/mod.rs),
  which owns command order, rate limits, the outbound queue and the final drain. The pump
  reaches the service only through the `SessionHost` trait, so its tests need no `AppState`.
- **Editor file search.** The [editor domain](../packages/editor/src/editor/file_search.rs)
  walks the authorized root on a few threads, merges environment files, reports unreadable
  entries and sorts what it found by path. [ranking.rs](../packages/editor/src/editor/file_search/ranking.rs)
  then scores the relative paths and ranks the matches: only the top 200 fuzzy matches read
  their modification times. Recent files use dates collected during the walk.
- **Git status.** The [Git domain](../packages/git/src/) runs `git status --porcelain=v2` and decodes
  its records once, in [porcelain/entries.rs](../packages/git/src/porcelain/entries.rs), into rows
  that borrow the command output. The [live summary](../packages/git/src/porcelain/summary.rs) counts
  changes with the same decoder, without building a file list. File listings, checkout
  validation and index selection read the same rows. With `-z`, whitespace in a path is
  significant, including immediately after the field separator.
- **Queued mesh launches.** The [launch queue](../packages/mesh/src/launch_queue/deliver.rs) claims a
  launch under a lease. One [attempt](../packages/mesh/src/launch_queue/attempt.rs) bound to that lease
  checks the launch UUID on the peer before requesting a project, marks the launch sent
  before the spawn, then settles or retries it. Pending first prompts reuse the same
  [retry policy](../packages/mesh/src/launch_queue/retry.rs). See [the offline queue](MESH.md#offline-queue).
- **Project MCP tools.** The [MCP domain](../packages/mcp/src/) owns the project tools end to end:
  transport, source identity, target selection, permissions and effects.
  [project_schema.rs](../packages/mcp/src/servers/project_schema.rs) takes each tool's description and
  input from the `*_schema.rs` modules beside it.
  The agents domain holds what a runtime knows of these servers, under
  [builtin_mcp](../packages/agents/src/builtin_mcp/): the ordered tool lists, the trust granted to an
  attached server and its connection state.
  The spawn schema reads the live provider registry.
  [spawn_arguments.rs](../packages/mcp/src/spawn_arguments.rs) decodes what an agent passes to
  `project_spawn_session` and normalizes branch modes.
- **Agent contracts.** [cadencr-agent-api](../packages/agent-api/src/lib.rs) defines runtime
  events, capabilities and sessions, shares catalog caching and CLI error handling,
  decodes question answers and copies missing worktree
  configuration. The service re-exports these modules under `domain::agents`.
- **Built-in providers.** The service resolves [`AgentRuntimeAdapter`](../packages/agent-api/src/adapter/adapter_trait.rs)
  through the [provider registry](../packages/agents/src/providers/registry.rs).
  The [Claude Code](../packages/claude-code/src/lib.rs) and [Codex](../packages/codex/src/lib.rs)
  runtimes depend on the agent API and their respective transport SDKs.
  The service supplies host callbacks and stored profiles to
  [Claude Code](../packages/service/src/assembly/claude_code.rs) and
  [Codex](../packages/service/src/assembly/codex.rs).
  The [OpenCode adapter](../packages/opencode/src/lib.rs) uses the agent API,
  the shared ACP boundary and its transport SDK. Its
  [service bindings](../packages/service/src/assembly/opencode.rs)
  supply process ownership, folder comparison, read-only session storage and MCP checks.
  The [Claude](../packages/claude-agent-sdk-rs/), [Codex](../packages/codex-app-server-sdk-rs/)
  and [OpenCode](../packages/opencode-sdk-rs/) SDKs handle protocol details
  and share [cli-discovery](../packages/cli-discovery/) to locate executables.
- **Agent Client Protocol.** OpenCode and installed providers use the
  [ACP client and hooks](../packages/acp/src/lib.rs). The service links the
  [session engine](../packages/acp-runtime/src/lib.rs) for prompts, replies,
  event delivery and shutdown. The [host](../packages/agents/src/acp/mod.rs)
  supplies process ownership, shutdown state and MCP authorization. The
  engine cannot grant automatic approval without a host decision.
- **Installed providers.** [`GenericAcpAdapter`](../packages/agents/src/providers/installed/adapter.rs)
  consumes [ACP descriptors](./PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md).
  [In-tree providers](../plugins/providers/) use [provider-plugin-sdk-rs](../packages/provider-plugin-sdk-rs/)
  to implement the [package contract](./PROVIDER_SPEC/PROVIDER_PACKAGE.md).
  See [capability projection](./PROVIDER_SPEC/CAPABILITY_PROJECTION.md).
- **Distribution.** The CLI and service use [plugin-core](../packages/plugin-core/)
  for validation, [registry-core](../packages/registry-core/) for signed metadata
  and [registry-publisher](../packages/registry-publisher/) for publication.
  [ADR 0001](./adr/0001-registry-trust-generations.md) explains the trust root.
- **Custom tabs.** The [renderer broker](../packages/desktop/src/lib/plugin-tabs/)
  shares the [tab-sdk](../packages/tab-sdk/) protocol with [tab UIs](./CUSTOM_TABS.md).
  [tab-kit](../packages/tab-kit/) supplies UI components. The [service host](../packages/plugins/src/plugin_tabs/)
  and [tab-backend-sdk-rs](../packages/tab-backend-sdk-rs/) share the [native stdio protocol](./TAB_BACKEND_PROTOCOL.md).
- **Site and visuals.** [landing](../packages/landing/) builds the website and
  public docs. It shares [brand](../packages/brand/) assets with the desktop.
