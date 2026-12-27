# CadencR

## Run agents. Stay in control. Ship.

The desktop workspace for managing AI coding agents. **Run Claude Code, Codex, Cursor, and OpenCode across projects. See their progress, handle their requests, and steer the work from one place.**

[**Download for macOS →**](https://github.com/merkr-software/CadencR/releases/latest) · [Website & demo](https://cadencr.com) · [Documentation](https://cadencr.com/docs/) · [What's new](https://cadencr.com/news/)

**Free & open source · Local-first · Privacy controls · Apache 2.0**

[![The CadencR Agents page with six conversations from Claude Code, Codex, and OpenCode. One needs approval, one has a question, one is working, and the sidebar lists what waits under For me.](./.github/assets/readme/hero.png)](./.github/assets/readme/hero.png)

_One view for your agents across projects. Example projects._

```bash
brew install --cask merkr-software/cadencr/cadencr
```

**Bring the agents you already use. Add your repositories. Start delegating.** CadencR keeps parallel conversations organized and brings your attention back when an agent needs a decision.

## More parallel work. A clearer next move.

Start a feature with Claude Code, investigate a bug with Codex, and keep another project moving with Cursor or OpenCode. Give independent tasks their own Git worktree and branch. See whole conversations side by side on the Agents page, or focus on one workspace with split panes.

### Know which agent needs you next.

When an agent needs you, **For me** names the next action: answer a question, approve a command, inspect an error, fix CI, review a reply, or merge a ready proposal. Spend your attention on decisions while the other agents keep working.

[![An agent pauses for permission to run npm test: Allow once, Allow future requests, or Deny. The sidebar keeps pending requests, pinned conversations, and projects visible.](./.github/assets/readme/attention.png)](./.github/assets/readme/attention.png)

_The next decision is explicit: what the agent wants to run, and whether you allow it. Example project._

- **Keep your bearings.** Pinned conversations, saved sidebar views, live status, and keyboard navigation keep work across projects within reach. Hover over a conversation in the sidebar to see its state, pending request, to-dos, and last messages.
- **Make approvals legible.** Review plans, exact tool commands, and structured questions inside the conversation. Permission modes follow each provider's capabilities.
- **Keep the useful context.** Search conversations, inspect context usage, and rewind or fork with providers that support it.
- **Choose how files are shared.** Use a new worktree for independent edits, or deliberately reuse a checkout when conversations should share files. Worktrees isolate Git working copies; they are not permission sandboxes.

[Agents page](https://cadencr.com/docs/unified-agent-list/) · [Worktrees](https://cadencr.com/docs/worktrees/) · [Approvals](https://cadencr.com/docs/approvals/)

## Steer the conversation. Keep the context.

Open an agent's conversation and pick up where you left off. Read rendered responses, grouped tool calls, and inline diffs. See its model and context usage, attach files, ask a follow-up, or change direction while it works.

[![A focused Claude Code conversation in CadencR, with the task's branch, a code block and checklist, model and context controls, the message field, and other agents in the sidebar.](./.github/assets/readme/review.png)](./.github/assets/readme/review.png)

_A focused conversation, with the rest of your agents still within reach. Example project._

- **Choose per task.** Use the provider, model, profile, and supported thinking or permission controls that fit the work.
- **Resume with your bearings intact.** Search earlier messages, jump between your prompts, and revisit the code or file references in context.
- **Explore another direction.** Supported providers can rewind to a pre-turn code checkpoint or fork a conversation that shares the current checkout.
- **Drive it from the keyboard.** Navigate conversations, switch panes, and handle agent checkpoints without reaching for the mouse.

[Conversation guide](https://cadencr.com/docs/session-view/) · [Providers & profiles](https://cadencr.com/docs/providers/) · [Keyboard shortcuts](https://cadencr.com/docs/shortcuts/)

## Let your agents coordinate, too.

CadencR's **Project and Workspace MCP** give agents tools to find earlier work, read related conversations, and start or message other ones. The `/cadencr:*` skills turn those tools into ready-made workflows.

| Workflow                  | What CadencR makes possible                                                                                                                           |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Orchestrate a task**    | `/cadencr:orchestrate` splits a task into conversations with their own worktrees, merges their branches, and reports once.                            |
| **Compare models**        | `/cadencr:council` has several models answer and criticize each other. `/cadencr:race` has them build the same task, and you pick the one to merge.   |
| **Reuse prior work**      | Search session history across projects and read the relevant conversation before starting again.                                                      |
| **Schedule a follow-up**  | Send a prompt once or on a recurring rule. Run a check first: success stays quiet; failure sends its output to the agent. The host must stay running. |
| **Use all your machines** | Pair computers and servers, start work on any of them, follow it from one sidebar, and hand it over to another machine.                               |
| **Steer from your phone** | Pair a phone or tablet over your LAN or Tailscale and return to the same conversations. Your computer remains the host.                               |

[MCP & orchestration](https://cadencr.com/docs/mcp/) · [Machines](https://cadencr.com/docs/machines/) · [Schedules](https://cadencr.com/docs/schedules/) · [Remote access](https://cadencr.com/docs/remote-access/)

## The tools around the agent, already in place.

When you need to inspect, test, or ship what an agent produced, open the relevant pane beside the conversation.

| Surface                 | What you can do                                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Editor**              | Edit with CodeMirror, LSP navigation, diagnostics, rename, search, splits, and Git blame — or use a real Neovim instance per session.                                                                          |
| **Terminal**            | Keep a real PTY, dev servers, and interactive commands rooted in the task's worktree.                                                                                                                          |
| **Browser**             | Test the running app in embedded Chromium and leave page comments for the agent. Browser MCP lets supported sessions click, fill, screenshot, and inspect console or network failures.                         |
| **Git & reviews**       | Review diffs, comment on lines, stage files, manage branches and stashes, preview commits, and follow pull request feedback from GitHub, GitLab, or Bitbucket. Send selected review threads back to the agent. |
| **Preview**             | Read PDF, Word, Excel, PowerPoint, CSV, and TSV output inside the workspace.                                                                                                                                   |
| **Layouts & actions**   | Arrange or save split layouts, let auto layout place references beside the agent, and run reusable project commands.                                                                                           |
| **Marketplace**         | Install themes, providers, language servers, custom tabs, sidebar pages, skills, and MCP servers. [Guide](https://cadencr.com/docs/marketplace/)                                                               |
| **Custom tabs & pages** | Add your own project tools to the workspace or the sidebar. [Guide](./docs/CUSTOM_TABS_GUIDE.md) · [SDK](./packages/tab-sdk/README.md) · [Examples](./examples/custom-tabs/README.md). Currently desktop only. |

## Your machine. Your agents. Your code.

- **Local workspace.** CadencR runs on your computer and stores its workspace state locally. Remote access is opt-in.
- **Your existing agent accounts.** Install and authenticate the native CLI you want to use. CadencR runs it locally; requests to the provider follow that agent's own configuration and service.
- **Privacy controls.** Diagnostics and detailed usage analytics start off. A separate monthly installation counter starts on when configured, independently of the detailed telemetry decision, and has its own off switch in Settings. Declining detailed telemetry leaves that counter setting unchanged. No prompts, your code, conversation content, session replay, or log dumps are sent. [Data and setup details](./docs/TELEMETRY.md). No additional CadencR subscription; your agent provider's pricing and usage limits still apply.
- **Open source under Apache 2.0.** Inspect the implementation, build from source, and adapt it to your workflow.

Built-in integrations support **Claude Code, Codex, and OpenCode**. **Cursor** and **Antigravity** are available as official provider plugins from the marketplace. Local ACP connectors let you bring additional agents. Models, permission modes, rewind, and other controls depend on what each provider supports. [Provider setup and capabilities →](https://cadencr.com/docs/providers/)

## Install

### macOS

Desktop builds are available for **Apple Silicon and Intel**.

```bash
brew install --cask merkr-software/cadencr/cadencr
```

Or [download the latest DMG / ZIP from GitHub Releases](https://github.com/merkr-software/CadencR/releases/latest).

1. **Install and authenticate an agent CLI:** Claude Code, Codex, or OpenCode. For Cursor, install the Cursor CLI, run `agent login`, then add the Cursor provider plugin from the marketplace.
2. **Open CadencR and add a repository.** Start a task with a new worktree or an existing checkout.
3. **Choose your agent and model.** Send a prompt, then open the editor, browser, terminal, or Git beside it.

[Get oriented with the workspace guide →](https://cadencr.com/docs/feature-workspace/)

From a terminal, the [`cadencr` command](https://cadencr.com/docs/cli/) opens projects and files, adds projects, starts updates, and runs CadencR headless on a server for paired devices (`cadencr serve`). Install it from **Settings → General → Command line**.

Linux x86-64 packages (AppImage, DEB, RPM) are an alpha, published by hand as `vX.Y.Z-linux-alpha` prereleases ([Linux packages](./docs/LINUX_PORTING_PLAN.md)); native Windows packages are planned. For source builds, follow the [Linux setup](./docs/LINUX_SETUP.md) or [Windows / WSL setup](./docs/WINDOWS_WSL_SETUP.md).

> CadencR is early `0.x` software, with fast iteration and frequent updates. [Report a bug](https://github.com/merkr-software/CadencR/issues/new/choose) or [join the discussion](https://github.com/merkr-software/CadencR/discussions).

### Run from source

Use the latest code or contribute to the product.

#### Requirements

| Dependency          | Setup                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Node.js 22.23.5** | Pinned in `.nvmrc`; supported range `>=22.23.5 <23.0.0`. Run `nvm use`, or configure fnm to use the file.    |
| **pnpm**            | Run `corepack enable`; `package.json` pins the version.                                                      |
| **Rust**            | Install with [rustup](https://rustup.rs/). `rust-toolchain.toml` selects the toolchain, rustfmt, and clippy. |
| **watchexec**       | `pnpm dev` uses it to restart the service: `brew install watchexec`. `cargo-watch` is a fallback.            |
| **Python 3.11+**    | The root script tests need it. The hooks find it on PATH or in Homebrew, pyenv, uv or `/usr` themselves.     |
| **An agent CLI**    | Install and authenticate at least one supported agent.                                                       |

Using Nix? `nix develop` supplies the Node.js version pinned in `.nvmrc`, Python 3, rustup, watchexec, and native libraries. Corepack supplies pnpm.

#### Setup

```bash
git clone https://github.com/merkr-software/CadencR.git
cd CadencR

corepack enable
pnpm install
pnpm setup:dev   # .env files, shared dev token, Electron binary
pnpm doctor      # verify the environment
pnpm dev         # desktop + Rust service + landing site
```

`pnpm setup:dev` is safe to rerun: it creates missing `.env` files with a shared token and installs Electron. Existing `.env` files are preserved. If the service and desktop tokens differ, run `pnpm setup:dev --fix-token`. Add `--precompile` to build the Rust targets ahead of the first launch.

`pnpm doctor` prints a fix for each detected problem. Use it first if development startup fails. `pnpm start` starts only the desktop; use `pnpm dev` to run the service too.

#### Git worktrees

In a linked worktree, use `pnpm dev:configure-worktree` in place of `pnpm setup:dev`. It copies the main checkout's environment, assigns separate ports and an Electron profile, and seeds a dev database from the main checkout when available. An automated worktree setup can run:

```bash
pnpm install && pnpm dev:configure-worktree && pnpm dev:precompile
```

Its counterpart, `pnpm dev:destroy-worktree`, belongs in the project's worktree destroy commands. Before CadencR removes the worktree, it stops the processes running the worktree's code, purges the QA runs started from it, and removes its Electron dev profile, CodeGraph daemon entry, Linux container volumes and Claude Code scratchpads. It refuses the main checkout, and `--dry-run` lists what it would do. A worktree created before the script existed can run the main checkout's copy: `node <main checkout>/scripts/destroy-worktree-dev.mts`.

```bash
pnpm dev:destroy-worktree
```

## Libraries

Build custom tabs and agent providers with the public libraries below. Each
package follows its own semver, independent of the desktop app.

| Library                | Registry                                                   | Documentation                                                            | README                                                      |
| ---------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------- |
| `@cadencr/tab-sdk`     | [npm](https://www.npmjs.com/package/@cadencr/tab-sdk)      | [Host API, React hooks, and testing](https://cadencr.com/docs/tab-sdk/)  | [tab-sdk](./packages/tab-sdk/README.md)                     |
| `@cadencr/tab-kit`     | [npm](https://www.npmjs.com/package/@cadencr/tab-kit)      | [Components, theme, and Tailwind v4](https://cadencr.com/docs/tab-kit/)  | [tab-kit](./packages/tab-kit/README.md)                     |
| `cadencr-tab-backend`  | [crates.io](https://crates.io/crates/cadencr-tab-backend)  | [Native custom tab backends](https://cadencr.com/docs/tab-backend/)      | [tab-backend](./packages/tab-backend-sdk-rs/README.md)      |
| `cadencr-provider-sdk` | [crates.io](https://crates.io/crates/cadencr-provider-sdk) | [Agent provider command harness](https://cadencr.com/docs/provider-sdk/) | [provider-sdk](./packages/provider-plugin-sdk-rs/README.md) |

Start with the [libraries overview and custom tab quick start](https://cadencr.com/docs/libraries/).

## Development

| Command                                   | Purpose                                              |
| ----------------------------------------- | ---------------------------------------------------- |
| `pnpm dev`                                | Run the desktop, service, and landing site.          |
| `pnpm build`                              | Build the desktop app.                               |
| `pnpm test`                               | Run Vitest, Rust tests, and repository script tests. |
| `pnpm lint`                               | Check provider boundaries, oxlint, and clippy.       |
| `pnpm format`                             | Format with oxfmt and rustfmt.                       |
| `pnpm --filter @cadencr/desktop ts-check` | Check desktop TypeScript.                            |
| `pnpm --filter @cadencr/desktop knip`     | Detect unused exports.                               |
| `pnpm doctor`                             | Diagnose the development environment.                |

For Rust commands, use `pnpm rust -- <args>`. Build artifacts stay isolated in each checkout's `target/`; `pnpm rust:storage` reports disk usage. See [CONTRIBUTING.md](./CONTRIBUTING.md) for checks, build storage, conventions, and the PR process.

### Under the hood

| Package                                 | Role                                                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `packages/desktop`                      | Electron shell and React workspace.                                                                        |
| `packages/service`                      | Rust API and WebSocket service; packaged as the desktop sidecar.                                           |
| `packages/base` and the domain crates   | Git, agents, projects, conversations, plugins, mesh, schedules, editor, terminal, and MCP, one crate each. |
| `packages/*-sdk-rs`                     | Focused transport SDKs for the agent integrations.                                                         |
| `packages/cli-discovery`                | Discover locally installed agent CLIs.                                                                     |
| `packages/cli`                          | The `cadencr` command, bundled with the app and the server archive.                                        |
| `packages/app-paths-rs`                 | Per-user data, config, and cache locations on macOS and Linux.                                             |
| `packages/tab-sdk` · `packages/tab-kit` | Custom tab SDK and design system.                                                                          |
| `packages/brand` · `packages/landing`   | Shared brand assets, marketing site, documentation, and news.                                              |

The desktop communicates with the service over HTTP and WebSocket. Provider adapters connect the service to local agent CLIs through the Rust SDKs.

## Build with us

- [**Report a bug or request a feature**](https://github.com/merkr-software/CadencR/issues/new/choose).
- [**Share a workflow or ask a question**](https://github.com/merkr-software/CadencR/discussions).
- [**Contribute code, documentation, or a custom tab**](./CONTRIBUTING.md).
- Follow the [Code of Conduct](./.github/CODE_OF_CONDUCT.md); report vulnerabilities through [private security reporting](https://github.com/merkr-software/CadencR/security/advisories/new).

[**Download CadencR →**](https://github.com/merkr-software/CadencR/releases/latest) · [Read the docs](https://cadencr.com/docs/) · [Apache 2.0 license](./LICENSE)
