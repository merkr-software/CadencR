# AGENTS.md

Cadencr is a desktop IDE for multiple AI coding agents: pnpm/Turborepo, React/Electron frontend, Rust backend and SDKs. Cursor and Codex read this file; `CLAUDE.md` imports it for Claude Code.

## Safety

- Never delete, truncate, overwrite, or replace the production database: `~/.cadencr/database/` on macOS, `$XDG_DATA_HOME/cadencr/database/` on Linux. It holds the user's real conversations.
- Dev, worktree and QA databases are disposable. Never start a service on a copy of a database that holds real schedules or agents: it would fire those schedules and stop the live app's agents. Use a fresh file.
- Never reset, revert, restore away, or otherwise roll back committed or uncommitted work unless the user has sent exactly `I approve this rollback`.

Details: [no-destructive-ops](.claude/rules/no-destructive-ops.md).

## Finding Context

Read what the change needs, not everything below; a typo fix needs none of it.

- **Rules:** the [index](#rules) says what each file in `.claude/rules/` covers and which paths it applies to. Open the ones that cover your change, and skip any already in your context (Claude Code loads them by itself). The two marked **Every task** are summarized in this file: follow the summary, and open them when you handle a database, a rollback or a tracked document. Scoped `AGENTS.md` files index the same rules; when one on the path to a file you edit holds instructions of its own, follow them too.
- **[CONTRIBUTING.md](CONTRIBUTING.md):** setup, worktrees, branches, commit conventions, pre-commit checks, PRs. Go to the section you need.
- **[DESIGN.md](DESIGN.md):** visual changes to the desktop. It is very long: read the sections named in the [design-system](.claude/rules/design-system.md) rule.
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md):** how the processes and packages fit together. `docs/REWIND_AND_FORK.md`: rewind and fork. `docs/PROVIDER_SPEC/`: agent providers.

## Repository Map

- `packages/desktop/`: Electron + React (`@cadencr/desktop`); `@` aliases `src/`. Requests to the backend use HTTP (Axios, generated client); updates arrive over WebSocket.
- `packages/service/`: Rust backend (axum, utoipa), packaged as the Electron sidecar. Its `src/` holds two crates: `cadencr-host` (`host.rs`, manifest in `packages/host/`), with the HTTP and WebSocket server, maintenance, push notifications and telemetry, and `cadencr-service`, which links the host and the providers.
- `packages/base/` (`cadencr-base`): what every backend domain builds on: `AppError`, database and migrations, settings files, `shared/` helpers. It knows no domain; the host re-exports it as `crate::error`, `crate::shared` and `crate::domain::settings*`.
- `packages/git/` (`cadencr-git`): the git domain, from commands and worktrees to live status and forges, with its routes and `GitState`. It uses the base only; the host re-exports it as `crate::domain::git` and `crate::domain::checkpoints`.
- `packages/agents/` (`cadencr-agents`): the agents domain: provider registry and host integrations, settings a prompt resolves to, process ownership, extensions, updates, sub-agents and history imports, with its routes and `AgentsState`. It uses the base, `packages/git/` and the agent contracts; the host re-exports it as `crate::domain::agents`, `crate::domain::imports` and `crate::domain::subagents`.
- `packages/projects/` (`cadencr-projects`): the projects domain: projects, conversations as records and folders, worktree preparation, layouts, comments, custom actions and search, with its routes and `ProjectsState`. It uses the crates above and reaches the rest of the service through `ProjectsHost`; the host re-exports its modules under `crate::domain`.
- `packages/conversations/` (`cadencr-conversations`): the conversations domain: an agent's turn from prompt to result, its transcript, status, questions and permissions, the prompt queue, goals, visuals, usage counts and the resume after a restart, with its routes and `ConversationsState`. It uses the crates above and reaches the rest of the service through `ConversationsHost`; the host re-exports its modules under `crate::domain`.
- `packages/plugins/` (`cadencr-plugins`): the plugins domain: the marketplace, custom tabs and pages, themes, and plugins of several parts, with their routes and `PluginsState`. It uses the crates above and embeds the archives of `packages/tab-sdk/` and `packages/tab-kit/`; the host re-exports its modules under `crate::domain`. Not to be confused with `plugins/`, the official plugins, nor with `packages/plugin-core/`, the formats the CLI shares.
- `packages/mesh/` (`cadencr-mesh`): the mesh domain: this machine among the user's others (identity, pairing, sync, revocations), launches queued for another machine, placement, and remote access (listener, device pairing and tokens), with its routes and `MeshState`. It uses the crates above except `packages/plugins/`, and reaches the rest of the service through `MeshHost`; the host re-exports it as `crate::domain::mesh` and `crate::domain::remote`.
- `packages/schedules/` (`cadencr-schedules`): the schedules domain: work started later without the user in front (schedules, their conditions and their runs, here or on another machine), the usage limits that pause conversations until their reset (quotas), and the pull requests whose CI an agent looks after (`pr_autopilot`), with its routes and `SchedulesState`. It uses the crates above except `packages/plugins/`, and reaches the rest of the service through the contexts of the projects, conversations and mesh domains, with no host trait of its own; the host re-exports it as `crate::domain::schedules`, `crate::domain::quotas` and `crate::domain::pr_autopilot`.
- `packages/editor/` (`cadencr-editor`): the editor domain: the files of a project (reads, writes, searches, tree, previews, formatting, and telling clients when they change), and the language servers (LSP) from their installation to their sockets, with its routes and `EditorState`. It uses the base, `packages/agents/`, `packages/projects/` and `packages/plugins/`, and asks the rest of the service for nothing; the host re-exports it as `crate::domain::editor` and `crate::domain::lsp`.
- `packages/terminal/` (`cadencr-terminal`): the terminal domain: what a conversation runs on this machine next to its agent (terminals, the built-in Neovim, the ports its processes listen on, the CPU and memory they use), with its routes and `TerminalState`. It uses the crates above except `packages/mesh/` and `packages/schedules/`, and asks the rest of the service for nothing; the host re-exports its modules under `crate::domain`.
- `packages/mcp/` (`cadencr-mcp`): the MCP domain: the servers Cadencr gives its agents (project, workspace, browser), as the `mcp-serve` subprocess an agent launches and as the `/internal/mcp/*` routes its tools call; with the replies, gates and merges one session follows for another, on this machine or another. It has its routes, `McpState` and `McpControlContext`. It uses the crates above except `packages/plugins/`, `packages/editor/` and `packages/terminal/`, and asks the rest of the service for nothing; the host re-exports it as `crate::domain::mcp`.
- `packages/agent-api/`: runtime contracts for providers. `packages/claude-code/`, `packages/codex/`, `packages/opencode/` hold the standalone runtime adapters.
- `packages/*-sdk-rs/`: provider transport and protocol only; business behavior belongs in the adapters. `packages/cli-discovery/` detects agent CLIs.
- `packages/landing/`: Astro marketing site and docs. `packages/brand/`: brand assets. `plugins/`: official marketplace plugins.

## Commands

Use pnpm and the Node version pinned by `.nvmrc` (`>=22.23.5 <23.0.0`).

| Command | Purpose |
| --- | --- |
| `pnpm --filter @cadencr/desktop exec vitest related --run src/lib/foo.ts` | Desktop tests covering the files you changed |
| `pnpm --filter @cadencr/desktop ts-check` / `lint` / `knip` | Desktop types / lint / unused exports |
| `pnpm rust -- test -p cadencr-host <filter>` | Matching backend unit tests (`-p cadencr-base` for `packages/base/`, `-p cadencr-git` for `packages/git/`, `-p cadencr-agents` for `packages/agents/`, `-p cadencr-projects` for `packages/projects/`, `-p cadencr-conversations` for `packages/conversations/`, `-p cadencr-mesh` for `packages/mesh/`, `-p cadencr-plugins` for `packages/plugins/`, `-p cadencr-schedules` for `packages/schedules/`, `-p cadencr-editor` for `packages/editor/`, `-p cadencr-terminal` for `packages/terminal/`, `-p cadencr-mcp` for `packages/mcp/`) |
| `pnpm rust -- test -p cadencr-service --test <file>` | One integration test file from `packages/service/tests/` |
| `pnpm rust -- <args>` | Every other Cargo command, in place of bare `cargo` |
| `pnpm qa:up` / `pnpm qa:down <run>` | Start / stop an isolated run of the app (see the `qa` skill) |
| `pnpm dev` | Desktop, service watcher and landing site; requires `watchexec` or `cargo-watch` |
| `pnpm doctor` | Diagnose toolchain, environment, ports, watcher and Electron |
| `pnpm test` / `pnpm lint` / `pnpm format:check` | Whole workspace, slow; CI runs them |
| `pnpm build` / `pnpm format` | Build the desktop app / format the workspace |

The Rust wrapper isolates `CARGO_TARGET_DIR` per worktree and strips `RUSTC_WRAPPER` / `SCCACHE_*`.

## Definition of Done

Carry a change through to this point before handing it back. A first version that compiles is not a stopping point.

1. The request is met end to end.
2. The checks the change affects pass: related tests, lint, types, and `knip` for the frontend. CI runs the full set.
3. A change in application behavior has been exercised in a running app with the `qa` skill: real interactions in Electron as soon as anything the user sees can change, whichever layer you edited, and real API calls when nothing visible does. Documentation-only changes need only the document and generator checks.
4. Your final message says what changed, which checks ran and their result, and what remains unverified, including on macOS or Linux when behavior can differ.

Run tests, linters, type checks, `pnpm qa:up` and builds that stay inside the checkout, fix what your change broke and rerun the affected ones without asking at each step: none of them touches the production database. Two limits:

- A QA run isolates the database and the app's data, not the user's `HOME`: agent CLIs read the real `~/.claude` and `~/.codex` and use the user's accounts. Do not edit those folders, copy credentials, or install skills or MCP servers without the user's go-ahead.
- Ask before a command that installs something on the machine. `pnpm build:local:linux` does: it ends with `sudo apt install`, unless `CADENCR_LOCAL_INSTALL_DRY_RUN=1` is set.

Commit, push, publish or release only when the user asks.

If something blocks part of the task, finish the rest and say what is missing and why.

## Development Gotchas

- `pnpm start` runs the desktop only: it builds the service binary but does not run the service or its watcher. Use `pnpm dev` for a working stack. `pnpm dev:precompile` warms the Rust build in a fresh worktree.
- Debug service builds require `packages/service/.env`; the desktop also needs its own `.env`. `CADENCR_AUTH_TOKEN` must equal desktop's `VITE_API_TOKEN` (sent as `X-Cadencr-Token`, not `Authorization`). Required service keys also include `CADENCR_DB_PATH`, `CADENCR_RUST_PORT`, and `CADENCR_FRONTEND_PORT`. Defaults: frontend `1420`, service `5005`. Use `pnpm setup:dev`, or `pnpm dev:configure-worktree` in a linked worktree, to create matching configuration. Never commit `.env` files.
- Remote access requires a built renderer: set `CADENCR_RENDERER_DIR=../desktop/out/renderer` and rebuild after frontend changes; Vite's dev server cannot serve it.
- Dependency policy in `pnpm-workspace.yaml` enforces a 14-day `minimumReleaseAge`, `blockExoticSubdeps`, and `trustPolicy: no-downgrade`. Fresh packages require an explicit `minimumReleaseAgeExclude` entry.

## Documentation

Tracked docs hold only what stays true after the task: reference, contracts, runbooks and `docs/adr/`. QA reports, investigation notes, plans, progress checkpoints and handoffs go in the PR description, the issue or your final reply. When work lands, update the reference doc to the new state instead of appending history. Details: [no-session-docs](.claude/rules/no-session-docs.md).

## Skills

Sources live in `.agents/skills/<name>/SKILL.md`; `.claude/skills/` links to them. Codex lists skills by name only, so this table says when each one applies. Read the skill before starting its workflow.

| Task | Skill |
| --- | --- |
| Query or modify the Cadencr database | `db` |
| Validate running app behavior | `qa` |
| Prepare/publish a release | `release` |
| Write or change any SQLite/sqlx migration, above all a destructive one, a schema rebuild, a foreign key or a data cleanup | `migration-safety` |
| Add or modify keyboard shortcuts | `keyboard-shortcuts` |
| Simplify, verify, and prepare commits | `finish-job` |
| Investigate or fix slowness, freezes, or resource use; any `perf` commit | `perf` |

Treat `/qa` and `/finish-job` as invocations of those skills even when the agent does not provide native slash commands. `finish-job` includes its own commit-plan approval step.

## Rules

Generated from `.claude/rules/*.md`, like the scoped `AGENTS.md` files: edit those sources and run `pnpm build:agents-md`. Preserve tool-managed blocks outside the markers.

<!-- begin:rules -->

| Rule | Covers | Applies to (repository-relative) |
| --- | --- | --- |
| [backend-contracts](.claude/rules/backend-contracts.md) | New endpoints, generated API client, error shape, WebSocket envelope, shared Rust helpers | `**/*.rs`, `packages/desktop/src/api/**`, `packages/desktop/src/stores/ws-*.ts`, `packages/desktop/src/lib/ws-*.ts` |
| [bon-builders](.claude/rules/bon-builders.md) | Rust builders and constructors use `bon` | `**/*.rs` |
| [components](.claude/rules/components.md) | Where React components live and which primitives to reuse | `packages/desktop/src/components/**` |
| [database](.claude/rules/database.md) | SQLite migrations and database startup | `packages/base/src/shared/db.rs`, `packages/base/src/shared/migrate/**`, `packages/service/src/startup/database.rs`, `packages/service/migrations/**` |
| [design-system](.claude/rules/design-system.md) | Visual changes to the desktop UI, and which part of `DESIGN.md` to read | `packages/desktop/src/**`, `packages/desktop/index.html`, `packages/desktop/electron/main/splash*.ts` |
| [error-handling](.claude/rules/error-handling.md) | Surfacing errors to the user, and dropping a `Result` on purpose | `**/*.rs`, `**/*.ts`, `**/*.tsx`, `**/*.mts`, `**/*.mjs`, `**/*.cjs`, `**/*.js` |
| [explicit-state](.claude/rules/explicit-state.md) | Loading state for async operations in the UI | `packages/desktop/src/**`, `packages/desktop/index.html`, `packages/desktop/electron/main/splash*.ts`, `packages/desktop/electron/main/startup-splash.ts` |
| [file-size](.claude/rules/file-size.md) | File and function length limits | `**/*.rs`, `**/*.ts`, `**/*.tsx`, `**/*.mts`, `**/*.mjs`, `**/*.cjs`, `**/*.js` |
| [frontend-performance](.claude/rules/frontend-performance.md) | Render cost on hot paths, Zustand selectors, virtualization, hidden conversation workspaces | `packages/desktop/src/**` |
| [inline-rust-tests](.claude/rules/inline-rust-tests.md) | Where Rust unit and integration tests go | `**/*.rs` |
| [keyboard-shortcuts](.claude/rules/keyboard-shortcuts.md) | Keyboard access to user-facing actions | `packages/desktop/src/**/*.tsx`, `packages/desktop/src/lib/shortcuts/**`, `packages/desktop/src/**/*Shortcut*.ts`, `packages/desktop/src/**/*shortcut*.ts`, `packages/desktop/src/**/*Hotkeys*.ts` |
| [no-destructive-ops](.claude/rules/no-destructive-ops.md) | Production database, disposable databases, rollbacks | Every task |
| [no-optimistic-updates](.claude/rules/no-optimistic-updates.md) | State the backend owns follows its events, and the single source of agent status | `packages/desktop/src/**` |
| [no-session-docs](.claude/rules/no-session-docs.md) | What may be committed as documentation | Every task |
| [platform-support](.claude/rules/platform-support.md) | macOS and Linux behavior, and per-user paths | `packages/service/**`, `packages/host/**`, `packages/base/**`, `packages/git/**`, `packages/agents/**`, `packages/projects/**`, `packages/conversations/**`, `packages/mesh/**`, `packages/plugins/**`, `packages/schedules/**`, `packages/editor/**`, `packages/terminal/**`, `packages/mcp/**`, `packages/agent-api/**`, `packages/codex/**`, `packages/acp/**`, `packages/acp-runtime/**`, `packages/claude-code/**`, `packages/opencode/**`, `packages/process/**`, `packages/desktop/src/**`, `packages/desktop/electron/**`, `packages/desktop/build/**`, `packages/desktop/native/**`, `packages/desktop/scripts/**`, `packages/desktop/electron-builder*.yml`, `packages/app-paths-rs/**`, `packages/cli/**`, `packages/cli-discovery/**`, `packages/*-sdk-rs/**`, `packages/plugin-core/**`, `packages/registry-core/**`, `packages/registry-publisher/**`, `plugins/**`, `scripts/**` |
| [provider-boundaries](.claude/rules/provider-boundaries.md) | Where provider-specific code goes (Claude, Codex, OpenCode, ACP) | `packages/agent-api/src/**`, `packages/acp/src/**`, `packages/acp-runtime/src/**`, `packages/process/src/**`, `packages/claude-code/src/**`, `packages/codex/src/**`, `packages/opencode/src/**`, `packages/service/src/**`, `packages/base/src/**`, `packages/git/src/**`, `packages/agents/src/**`, `packages/projects/src/**`, `packages/conversations/src/**`, `packages/mesh/src/**`, `packages/plugins/src/**`, `packages/schedules/src/**`, `packages/editor/src/**`, `packages/terminal/src/**`, `packages/mcp/src/**`, `packages/desktop/src/**`, `packages/*-sdk-rs/src/**` |
| [routes](.claude/rules/routes.md) | TanStack routes, lazy pages, generated route tree | `packages/desktop/src/routes/**`, `packages/desktop/src/routeTree.gen.ts` |
| [strict-typing](.claude/rules/strict-typing.md) | No `any`, and validating external data in TypeScript | `**/*.ts`, `**/*.tsx`, `**/*.mts` |

<!-- end:rules -->

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->
