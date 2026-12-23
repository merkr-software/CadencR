---
description: macOS and Linux behavior, and per-user paths
paths:
  - "packages/service/**"
  - "packages/host/**"
  - "packages/project-mcp/**"
  - "packages/file-search-api/**"
  - "packages/file-search/**"
  - "packages/git-status-api/**"
  - "packages/git-status/**"
  - "packages/mesh-delivery-api/**"
  - "packages/mesh-delivery/**"
  - "packages/agent-api/**"
  - "packages/codex/**"
  - "packages/acp/**"
  - "packages/acp-runtime/**"
  - "packages/claude-code/**"
  - "packages/opencode/**"
  - "packages/process/**"
  - "packages/session-transport/**"
  - "packages/session-transport-api/**"
  - "packages/turn-api/**"
  - "packages/turn-engine/**"
  - "packages/desktop/src/**"
  - "packages/desktop/electron/**"
  - "packages/desktop/build/**"
  - "packages/desktop/native/**"
  - "packages/desktop/scripts/**"
  - "packages/desktop/electron-builder*.yml"
  - "packages/app-paths-rs/**"
  - "packages/cli/**"
  - "packages/cli-discovery/**"
  - "packages/*-sdk-rs/**"
  - "packages/plugin-core/**"
  - "packages/registry-core/**"
  - "packages/registry-publisher/**"
  - "plugins/**"
  - "scripts/**"
---

macOS and Linux are both supported products. Evaluate a change on both when it touches filesystem paths, process spawning, shell commands, executable discovery, keyboard modifiers, the updater, packaging, native dialogs, window chrome, Electron/runtime integration, or other shared behavior that can differ between them.

- Prefer a platform-neutral implementation. Where a branch is needed, keep the detection at one narrow boundary and cover each side with an automated test whenever practical.
- In your final message for such a change, say which macOS and Linux checks ran, which were automated, and which still need a real platform or a packaged artifact. A test on one system proves nothing about the other.

## Per-user paths

Build these paths through the `cadencr_app_paths` crate (`packages/app-paths-rs`; the service re-exports it as `shared::app_paths`) or `packages/desktop/electron/main/app-paths.ts` (Electron main), not from the home directory: those two modules keep the platforms in sync.

| Root | macOS | Linux |
| --- | --- | --- |
| Data (`database/cadencr.db`, `worktrees/`) | `~/.cadencr` | `$XDG_DATA_HOME/cadencr` (default `~/.local/share/cadencr`) |
| Config | `~/.cadencr/config` | `$XDG_CONFIG_HOME/cadencr` (default `~/.config/cadencr`) |
| Cache and logs | `~/.cadencr/cache` | `$XDG_CACHE_HOME/cadencr` (default `~/.cache/cadencr`) |
