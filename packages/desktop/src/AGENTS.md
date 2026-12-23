<!-- auto-generated from .claude/rules/ — edit those files and run pnpm build:agents-md -->

# AGENTS.md

These rules apply to frontend source under `packages/desktop/src/`.

Open the rules below that cover your change, and skip any already in your context. The root `AGENTS.md` lists the rest.

| Rule | Covers | Applies to (repository-relative) |
| --- | --- | --- |
| [backend-contracts](../../../.claude/rules/backend-contracts.md) | New endpoints, generated API client, error shape, WebSocket envelope, shared Rust helpers | `**/*.rs`, `packages/desktop/src/api/**`, `packages/desktop/src/stores/ws-*.ts`, `packages/desktop/src/lib/ws-*.ts` |
| [design-system](../../../.claude/rules/design-system.md) | Visual changes to the desktop UI, and which part of `DESIGN.md` to read | `packages/desktop/src/**`, `packages/desktop/index.html`, `packages/desktop/electron/main/splash*.ts` |
| [error-handling](../../../.claude/rules/error-handling.md) | Surfacing errors to the user, and dropping a `Result` on purpose | `**/*.rs`, `**/*.ts`, `**/*.tsx`, `**/*.mts`, `**/*.mjs`, `**/*.cjs`, `**/*.js` |
| [explicit-state](../../../.claude/rules/explicit-state.md) | Loading state for async operations in the UI | `packages/desktop/src/**`, `packages/desktop/index.html`, `packages/desktop/electron/main/splash*.ts`, `packages/desktop/electron/main/startup-splash.ts` |
| [file-size](../../../.claude/rules/file-size.md) | File and function length limits | `**/*.rs`, `**/*.ts`, `**/*.tsx`, `**/*.mts`, `**/*.mjs`, `**/*.cjs`, `**/*.js` |
| [frontend-performance](../../../.claude/rules/frontend-performance.md) | Render cost on hot paths, Zustand selectors, virtualization, hidden conversation workspaces | `packages/desktop/src/**` |
| [keyboard-shortcuts](../../../.claude/rules/keyboard-shortcuts.md) | Keyboard access to user-facing actions | `packages/desktop/src/**/*.tsx`, `packages/desktop/src/lib/shortcuts/**`, `packages/desktop/src/**/*Shortcut*.ts`, `packages/desktop/src/**/*shortcut*.ts`, `packages/desktop/src/**/*Hotkeys*.ts` |
| [no-optimistic-updates](../../../.claude/rules/no-optimistic-updates.md) | State the backend owns follows its events, and the single source of agent status | `packages/desktop/src/**` |
| [platform-support](../../../.claude/rules/platform-support.md) | macOS and Linux behavior, and per-user paths | `packages/service/**`, `packages/host/**`, `packages/project-mcp/**`, `packages/file-search-api/**`, `packages/file-search/**`, `packages/git-status-api/**`, `packages/git-status/**`, `packages/mesh-delivery-api/**`, `packages/mesh-delivery/**`, `packages/agent-api/**`, `packages/codex/**`, `packages/acp/**`, `packages/acp-runtime/**`, `packages/claude-code/**`, `packages/opencode/**`, `packages/process/**`, `packages/session-transport/**`, `packages/session-transport-api/**`, `packages/turn-api/**`, `packages/turn-engine/**`, `packages/desktop/src/**`, `packages/desktop/electron/**`, `packages/desktop/build/**`, `packages/desktop/native/**`, `packages/desktop/scripts/**`, `packages/desktop/electron-builder*.yml`, `packages/app-paths-rs/**`, `packages/cli/**`, `packages/cli-discovery/**`, `packages/*-sdk-rs/**`, `packages/plugin-core/**`, `packages/registry-core/**`, `packages/registry-publisher/**`, `plugins/**`, `scripts/**` |
| [provider-boundaries](../../../.claude/rules/provider-boundaries.md) | Where provider-specific code goes (Claude, Codex, OpenCode, ACP) | `packages/agent-api/src/**`, `packages/project-mcp/src/**`, `packages/file-search-api/src/**`, `packages/file-search/src/**`, `packages/git-status-api/src/**`, `packages/git-status/src/**`, `packages/mesh-delivery-api/src/**`, `packages/mesh-delivery/src/**`, `packages/acp/src/**`, `packages/acp-runtime/src/**`, `packages/process/src/**`, `packages/claude-code/src/**`, `packages/codex/src/**`, `packages/opencode/src/**`, `packages/service/src/**`, `packages/desktop/src/**`, `packages/*-sdk-rs/src/**` |
| [routes](../../../.claude/rules/routes.md) | TanStack routes, lazy pages, generated route tree | `packages/desktop/src/routes/**`, `packages/desktop/src/routeTree.gen.ts` |
| [strict-typing](../../../.claude/rules/strict-typing.md) | No `any`, and validating external data in TypeScript | `**/*.ts`, `**/*.tsx`, `**/*.mts` |
