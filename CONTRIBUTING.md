# Contributing to Cadencr

Thanks for your interest in improving Cadencr! This guide covers coding conventions, commit style, and the pull request process.

By participating, you agree to the [Code of Conduct](./.github/CODE_OF_CONDUCT.md). Security issues follow a separate private flow — see [SECURITY.md](./.github/SECURITY.md).

---

## Local Development

Setup (prerequisites, `pnpm setup:dev`, `pnpm doctor`, worktrees) lives in the [README — Run from source](./README.md#run-from-source). Follow that first. The notes below assume your dev environment is running; when it is not, `pnpm doctor` names the problem and its fix.

See the [architecture guide](./docs/ARCHITECTURE.md) to find the process, package or source file that owns a change.

## Common Commands

The shared [command reference](./AGENTS.md#commands) lists development, build,
test, lint, format, and diagnostic commands. Use package-scoped checks while
iterating; the examples below supplement that reference.

Run only the desktop tests that cover the files you touched (paths relative to
`packages/desktop`):

```bash
pnpm --filter @cadencr/desktop exec vitest related --run src/lib/foo.ts
```

Run a task for a single package:

```bash
pnpm --filter @cadencr/desktop <script>
pnpm --filter @cadencr/service <script>
```

For cyclomatic complexity, dependency cycles, duplication, fragmentation and
files that frequently change together, see the [complexity checks](scripts/complexity/README.md).

### Isolated QA runs

`pnpm qa:up` starts the app on throwaway state for manual or agent QA, and
`pnpm qa:down <run>` stops and removes exactly what that run created. Several
runs can live side by side; the [`qa` skill](./.agents/skills/qa/SKILL.md) is
the full workflow.

```bash
pnpm qa:build                       # checks + Rust build, never times out
pnpm qa:up --skip-build             # --surface electron|renderer|service
pnpm -s qa env "<run>"              # shell exports: URLs, token, CDP port
pnpm -s qa cdp "<run>" screenshot x # also eval, click, type, key, targets
pnpm qa:down "<run>"                # --purge also drops evidence and logs
```

A run lives in `$CADENCR_QA_ROOT/<run-id>` (default `$TMPDIR/cadencr-qa`). It
owns a fresh database, a settings dir, free ports, a browser profile and a data
root passed as the service's `--data-dir` (`CADENCR_DATA_DIR`). That root
replaces `~/.cadencr` (macOS) or the XDG directories (Linux) for worktrees,
marketplace LSP servers, forge and remote credentials and caches, while `HOME`
stays real so agent CLIs keep their login. Without the flag the service
resolves those paths exactly as before. `pnpm qa:build --marketplace` compiles a
service with the repository's public catalog pins into `target/qa-marketplace`
to test marketplace installs.

### Electron conversation regressions

Run `pnpm qa:electron` from a configured checkout on macOS or Linux with
Python 3.9+ and a display. After `pnpm qa:build`, use
`pnpm qa:electron --skip-build` for repeated runs. On a headless Linux machine:

```bash
xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- pnpm qa:electron
```

The runner uses the same startup and cleanup as `qa:up` and `qa:down`.
It seeds two Git projects via HTTP, drives the development Electron window
over CDP and uses the real Rust service. The service runs with a throwaway
home and local provider executables. Claude supplies a model catalog and Codex
emits controlled deltas and launches real child processes. No provider account
is required. To inspect these fixtures manually, use
`pnpm qa:up --fixture-providers` and stop the run yourself with `pnpm qa:down`.

The runner exercises 20 scenarios in one isolated environment, in the following order.

- Provider and model selection, streaming across navigation, WebSocket
  recovery, Stop while another project streams, and **Stop agents and quit**
  followed by a restart with the same database and profile.
- Independent edits to the same file, saving an inactive tab, cancelling a
  batch close and keeping modified drafts beyond the tab limit.
- Cancelling and confirming archive cleanup for a disposable conversation,
  checking the worktree and branch with Git.
- External edits, deletion, stale overwrites and read-only files. Run as a
  user without elevated privileges so the write denial is real.
- Lost queue responses, retries, intentional repeats, edits and removal.
- Command approval and denial, question responses and history pagination
  across a conversation switch. Each history turn must finish in the service
  before the runner sends the next prompt.
- Recovery after a crash of the run's own service while Electron stays open.
  Only the eligible turn should resume. A user-stopped turn must stay stopped.

Fixture runs disable Chromium's HTTP cache to avoid exhausting resources
loading Vite modules on relaunch. The packaged Linux launch smoke test remains
separate.

The runner stops at the first failed scenario and shuts down the run. It keeps
`evidence.md`, logs and a failure screenshot when the renderer is reachable.
If the harness itself is killed, use `pnpm -s qa list`
and `pnpm qa:down "<run>"` for that run only. Treat local state and logs as
private. CI uploads only the summary and failure screenshot.

### Packaged local builds

Run:

```bash
pnpm build:local                 # macOS local package
pnpm build:local:linux           # Linux local packages
pnpm build:local --check-config  # validate configuration without compiling
```

Local packages use the Cargo `local` profile: release behavior and size
optimization, but no cross-crate LTO and 16 codegen units. This trades binary
size/runtime optimization for faster compilation; use `pnpm build` when checking
the production optimization profile. The first local build populates its own
`target/local/` cache; later builds reuse it. Both local and release packaging
compile only `cadencr-service`, not developer utility binaries such as `dump-openapi`.

These commands fetch the public marketplace, registry and Sentry/PostHog build
variables from `merkr-software/CadencR`, validate them, then compile on your
machine. Install GitHub CLI and authenticate with `gh auth login` to fetch the
configuration and enable these features.
If `gh` is absent, GitHub is unreachable, access is denied, or no build variables
are configured, the build continues with the managed marketplace and all telemetry
disabled. The command prints this fallback explicitly and removes inherited build
variables so stale shell exports cannot reactivate those features. A successfully
fetched but partial or malformed configuration still stops compilation.
Values are passed directly to child processes without shell evaluation or
writing a `.env` file. GitHub values replace inherited exports for these build
variables, including removing exports that no longer exist in GitHub.

All three telemetry variables (`CADENCR_SENTRY_DSN`, `CADENCR_POSTHOG_KEY`,
`CADENCR_POSTHOG_HOST`) must be present in a configured build. They are embedded
in the Rust service so the installed app can send telemetry according to the
user's preferences.
These commands do not upload Sentry source maps; see
[Telemetry](./docs/TELEMETRY.md#renderer-source-maps-and-release-correlation).

### Release compilation cache

`release-rust-cache.yml` warms Rust release dependencies on `main` when Cargo
manifests, lockfiles, the toolchain or cache tooling change. It uses the same
macOS ARM/Intel targets and Ubuntu 22.04 baseline as the release workflows.
Only dependencies are cached; each release recompiles workspace code with its
own marketplace and telemetry configuration and retains all smoke tests,
signing and notarization checks.

GitHub caches are scoped by ref: one version tag cannot read another tag's
cache, so warming on `main` is necessary. Wait for the warm job before tagging
to benefit from it. After eviction (GitHub drops a cache unused for seven days),
manually run **Warm release Rust dependencies** on `main`. A missing cache is safe and
falls back to a full build. Warming adds CI work when dependency inputs change
but moves that compilation off the release's critical path.

### CI caches

All caches share the repository's 10 GB quota; past it, GitHub evicts the least
recently used. `prune-ci-caches.yml` therefore deletes, after each push, the
caches a newer one of the same kind has replaced. `node scripts/prune-ci-caches.mjs
--dry-run` lists them. When a workflow starts saving another kind of cache, add
its key to `FAMILIES` in that script.

The Rust caches hold dependencies only, never the workspace's own crates. Their
test binaries alone take 7 to 8 GB, and Cargo would recompile the crates anyway: a
checkout gives every file a new date. Clippy's output is small, but most changes
to Rust touch a crate the others build on, so keeping it would save about 30
seconds of a 12-minute job.

## Rust Build Storage

Cargo targets are intentionally isolated per Git worktree. The main checkout
uses `./target/`; each linked worktree uses its own `<worktree>/target/`.
Repository scripts deliberately do not use `sccache`: it did not produce cache
hits between Cadencr worktrees and consumed another large machine-wide cache.
Incremental compilation is also disabled in the development and test profiles
to save disk space. The Cargo wrapper enforces `CARGO_INCREMENTAL=0`, including
when an inherited environment variable would otherwise enable it. Rebuilds
after source changes may take longer.

Do not set `CARGO_TARGET_DIR` to `.shared-cargo-target` or another shared path.
Sharing Cargo targets can mix branch artifacts, create lock contention, and
leave large directories behind after worktrees are removed. The repository's
Cargo wrapper overrides inherited `CARGO_TARGET_DIR` values to enforce the
per-worktree policy.

Use the wrapper for targeted Cargo commands:

```bash
pnpm rust -- test -p cadencr-base shared::migrate
pnpm rust -- test -p cadencr-service --test installed_acp_provider_test
pnpm rust -- check -p opencode-sdk-rs
```

The default development and test profiles also omit debug information to keep
every worktree's Cargo target small. Existing incremental caches are not removed
automatically; `pnpm rust:clean` / `pnpm rust:prune` below can reclaim old build
artifacts. Omitting debug information does not disable application logs. For a
debugger-oriented test run with line tables, use:

```bash
pnpm rust -- test --profile test-debug -p cadencr-host <test-name>
```

The service embeds the `@cadencr/tab-sdk` and `@cadencr/tab-kit` archives that a new
custom tab starts from. Git does not track them: the first Rust build makes them
(`packages/plugins/build.rs`), which needs `pnpm install`, and app builds always rebuild
them. In a checkout that already has them, refresh them after a change to either
package, or to a desktop component the kit bundles, with `pnpm vendor:tab-packages`.

Precompile the Rust targets used by `pnpm dev` without starting the app:

```bash
pnpm dev:precompile
```

Development precompiles and isolated QA Rust warm-ups share one build slot
across linked worktrees of the same repository. Cargo targets stay isolated
per worktree. On Linux, install `flock` from the `util-linux` package.

For Cadencr-managed worktrees, set the project's worktree setup commands to
`pnpm install && pnpm dev:configure-worktree && pnpm dev:precompile`. The setup
runs in the new worktree, so it gets its own `.env` ports and a warm local
`target/` before the first `pnpm dev`.
Set its destroy commands to `pnpm dev:destroy-worktree`: it runs in the
worktree before CadencR removes it and releases what lives outside the folder
(processes, QA runs, Electron dev profile, CodeGraph entry, Linux container
volumes, Claude Code scratchpads).

Inspect and clean storage with dry-run-first commands:

```bash
pnpm rust:storage                         # targets, dev databases and backups
pnpm rust:clean                           # preview cleaning the current target
pnpm rust:clean -- --release --apply      # remove current release artifacts
pnpm rust:prune                           # preview non-main targets unused for 14 days
pnpm rust:prune -- --older-than 7d --apply
```

`rust:prune` never cleans the main checkout, the current checkout, or symlinked
targets. Deleted artifacts are safe to rebuild, but applying a
cleanup causes the next Rust command in that worktree to perform a cold build.

### Dev databases

Dev databases are usually bigger than the Cargo targets, so worktrees keep
them cheap:

- `pnpm dev:configure-worktree` seeds a worktree's database as a copy-on-write
  clone of the main checkout's (`cp -c` on APFS, reflink elsewhere). The clone
  shares its blocks until either side writes, so a multi-GB database costs
  almost nothing per worktree.
- Only when that run clones the database, and the worktree's `CADENCR_DB_PATH`
  points at the clone, does it write a `cadencr.local.db.fresh-clone` marker
  next to it. The first start of a debug build then skips the pre-migration
  `VACUUM INTO` snapshot, which would be a full, unshared copy of data the main
  checkout still holds, and deletes the marker: from then on the worktree may
  hold data of its own, so every later migration backs up as usual. A database
  the worktree already had (rerunning the script never replaces it), a custom
  `CADENCR_DB_PATH` that may name a shared database, the main checkout and
  release builds always back up before migrating. Git ignores the marker, so a
  worktree whose service never started still removes cleanly.

`pnpm rust:storage` lists every dev database and the installed app's
`~/.cadencr/database`, and names the backups the service never rotates (legacy
`<version>.<hour>` snapshots without a source identity, hand-made `.bck`
copies). Nothing deletes those automatically: check you no longer need them,
then remove them yourself.

Troubleshoot the effective configuration with:

```bash
echo "${CARGO_TARGET_DIR:-<unset>}"
pnpm rust -- metadata --no-deps --format-version 1 | jq -r .target_directory
pnpm rust:storage
```

---

## Project Conventions

[`AGENTS.md`](./AGENTS.md) is the short agent entry point: essential constraints, commands, validation, and an index of applicable rules. Detailed rules have one source in [`.claude/rules/`](./.claude/rules/). This guide covers contributor setup and Git/release workflows; it is read when needed, not imported into every agent session.

### Agent instruction setup

| Agent       | Repository instructions                                                                                         | Shared skills                                |
| ----------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Cursor      | Root/scoped `AGENTS.md` indexes; read the linked rules for the task                                             | `.agents/skills/`                            |
| Claude Code | `CLAUDE.md` imports `AGENTS.md`; unscoped rules load at startup, path-scoped rules when matching files are used | `.claude/skills/` links to `.agents/skills/` |
| Codex       | `AGENTS.md` from root to working directory; read the linked rules and deeper instructions for edited files      | `.agents/skills/`                            |

Edit shared guidance in `AGENTS.md`, rules in `.claude/rules/`, and skills in `.agents/skills/`. Keep `CLAUDE.md` as the single `@AGENTS.md` import. `pnpm build:agents-md` generates source links and scopes, not copies of rule bodies: Claude's native loader and agents reading a source see the same text. Each rule's `description:` frontmatter fills the index's Covers column, so an agent opens only the rules its change needs. Give a rule `paths:` unless it applies outside code. The database, rollback and session-document constraints are intentionally summarized in `AGENTS.md`; other detailed policies belong in their rule files. Preserve the Turbo-managed block outside the generated index.

After editing rules, run `pnpm build:agents-md`, then `pnpm build:agents-md --check`; pre-commit and CI check the indexes too. Start a new session after instruction changes. In Claude Code, `/context` shows loaded memory files. For Cursor/Codex, check that the agent opens the rules that cover its change; links are discovery instructions, not automatic imports. The default Codex instruction budget is 32 KiB, which is a ceiling, not a target.

Loading conventions: [Cursor rules](https://cursor.com/docs/rules), [Cursor skills](https://cursor.com/docs/skills), [Claude Code imports](https://code.claude.com/docs/en/memory#import-additional-files), and [Codex instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md).

Keep persistent instructions short, concrete, and based on observed mistakes, and review them when a new model generation ships: remove what the model now does unprompted, word constraints plainly instead of adding emphasis, and enforce what cannot bend with a hook, a lint or CI. Put occasional procedures in skills or linked docs; do not repeat linter rules or maintain parallel `.cursor/rules/` copies. See [Claude Code best practices](https://code.claude.com/docs/en/best-practices#keep-claudemd-short), [OpenAI on instructions for GPT-6 Astra](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra), [Cursor rule guidance](https://cursor.com/docs/rules#best-practices), and [Codex best practices](https://learn.chatgpt.com/guides/best-practices#make-guidance-reusable-with-agentsmd). These are context-management recommendations, not a measured guarantee that a particular model will perform better.

---

## Issue and PR Labels

Maintainers keep labels intentionally simple. Contributors do not need to pick every label themselves, but please choose the most specific issue template and fill out the requested fields so maintainers can label quickly.

| Label               | Meaning                                      |
| ------------------- | -------------------------------------------- |
| `Feature`           | New user-visible capability or improvement   |
| `Fix`               | Bug fix or regression                        |
| `Desktop`           | Electron/React desktop app                   |
| `Backend`           | Rust service or SDK/backend integration work |
| `provider:claude`   | Claude-specific behavior                     |
| `provider:codex`    | Codex-specific behavior                      |
| `provider:opencode` | OpenCode-specific behavior                   |
| `Planned`           | Accepted and expected to be worked on        |
| `Will fix`          | Confirmed fix for a bug/regression           |
| `Not planned`       | Maintainers do not plan to work on this      |
| `Duplicated`        | Duplicate of another issue or PR             |

Provider labels should be used only when the work is truly provider-specific. Generic frontend/backend code should stay provider-neutral.

## Issue Lifecycle

1. Maintainers label the work as `Feature` or `Fix`.
2. Maintainers add `Desktop`, `Backend`, and provider labels when relevant.
3. Accepted work gets `Planned`; confirmed bugs get `Will fix`.
4. Work that will not be pursued gets `Not planned`; duplicates get `Duplicated`.
5. Closing PRs should use GitHub keywords such as `Closes #123` so issues close automatically on merge.

---

## Branching

Cadencr keeps `main` long-lived and creates a version-named integration branch for each
feature release:

| Branch                                          | Meaning                                                | What lands here                                                      |
| ----------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------------------------- |
| **`release/X.Y`** (for example, `release/0.10`) | Temporary integration branch for that release.         | Feature branches, dependency bumps, follow-up polish                 |
| **`main`**                                      | Releasable. Every commit is a valid release candidate. | Promotions from a version branch, urgent fixes, release-prep commits |

The branch never has the name of the release tag (`vX.Y.Z`): Git cannot tell the two apart in
`git push origin v0.10.0`, and `scripts/release.sh` refuses to tag while such a branch exists.

Release tags (`vX.Y.Z`) are always cut from `main`. Pushing a tag triggers
[`desktop-release.yml`](./.github/workflows/desktop-release.yml), which notarizes the app, publishes the
GitHub release, and updates the Homebrew cask — so a tag reaches users immediately and its version number
is spent for good. Linux ships as an alpha, by hand: once the release is published,
[`desktop-linux-release.yml`](./.github/workflows/desktop-linux-release.yml) builds the same tag for Linux
and publishes a dedicated `vX.Y.Z-linux-alpha` prerelease (`gh workflow run desktop-linux-release.yml -f release_tag=vX.Y.Z`).

**Why a version branch.** A feature is usually merged before it is polished. When the integration branch
is also the release source, that half-finished feature blocks every unrelated fix from shipping until the
polish is done. Keeping unpolished work on a branch named for its intended release means `main` can be
tagged at any moment, while the branch name makes the target milestone explicit.

```mermaid
gitGraph
   commit id: "v0.9.0" tag: "v0.9.0"
   branch release/0.10
   checkout release/0.10
   commit id: "feat: schedules"
   commit id: "polish: schedules"
   checkout main
   commit id: "fix: codex crash"
   commit id: "chore: prepare v0.9.1" tag: "v0.9.1"
   checkout release/0.10
   merge main
   commit id: "polish: schedules again"
   checkout main
   merge release/0.10
   commit id: "chore: prepare v0.10.0" tag: "v0.10.0"
```

### Day-to-day work

1. Find the active version branch for the upcoming feature release — for example, `release/0.10`.
2. Branch from that version branch, not `main`. Use short-lived branches named with a scope prefix and a
   short slug — for example `feat/desktop-sidebar-redesign`, `fix/session-runtime-status`,
   `chore/bump-electron`.
3. Rebase onto the latest version branch before opening a pull request, and target that branch with the PR.
4. Polish, follow-up fixes, and review feedback for that feature also go to the same version branch.
5. When the feature is genuinely done — tested in the running app, no known rough edges — a maintainer
   promotes the version branch into `main`.

```bash
git switch release/0.10 && git pull
git switch -c feat/my-thing
# …work, then open a PR against release/0.10…
```

### Promoting to `main`

Promotion is a maintainer action, which `/release X.Y.0` includes, and always a merge commit, so a release
range maps cleanly onto the set of promotions it contains:

```bash
git switch main && git pull
git merge --no-ff release/0.10
git push origin main
```

Promote whole, finished work only. If the version branch contains one polished feature and one still in progress,
wait — or land the finished part on `main` directly as its own branch off `main`.

### Urgent fixes while a version branch is mid-polish

This is the case the flow exists for. Branch off `main`, merge back into `main`, release, then **merge
`main` down into the active version branch in the same session**:

```bash
git switch main && git pull
git switch -c fix/urgent-thing
# …fix, test…
git switch main && git merge --no-ff fix/urgent-thing && git push origin main
git switch release/0.10 && git merge main && git push origin release/0.10   # never skip this
```

**The one rule that keeps this cheap:** `main` must never stay ahead of the active version branch. Every
commit that lands on `main` — a fix, a release-prep commit, a hotfix tag — gets merged down into that
version branch right away. Skip it once and the next promotion turns into conflict archaeology.

### Releasing

Releases run from `main` via the `release` skill (`.claude/skills/release/SKILL.md`). `/release vX.Y.Z`
ships the app, the Linux alpha, and every SDK, CLI and official plugin that changed. The agent needs you
twice, and does the rest on its own, including the pushes to `main`:

- **The words.** You validate the changelog, and the news post of a minor or major version. Nothing leaves
  the machine before: pushing `main` puts the news online, and pushing the app tag publishes the changelog.
- **The approvals.** The agent stops once every publication job waits in its protected environment, and
  gives you the list. `node scripts/release-gates.mjs --wait gate <run> …` is how it knows. Plugins need two
  more approvals afterwards, because the marketplace signs files that are already published.

What happens, for a feature release:

1. Promote the `release/X.Y` branch into `main`.
2. Prepare the release: write the changelog, then run `pnpm release:prepare vX.Y.Z`. It sets the version
   of every package of the app and refreshes both Cargo lockfiles and the digests of the official pages.
   `--tool cli=0.16.0` and `--plugin provider-cursor=0.1.7` bump what ships on its own version.
3. Push the preparation commit to `main`, and wait for its CI: `node scripts/release-ci-status.mjs --wait`.
4. Run `scripts/release.sh vX.Y.Z`. It checks the versions, the changelog, the CI of that very commit and
   the secret scan, then creates the local tag. Push the tag it names.

Then, by hand, delete the version branch and create the next one from the released `main`.

A tag spends its version for good, so what can fail runs before it:

- **Secret scan.** CI scans every commit since the last release (`scripts/scan-secrets.mjs`). A finding
  that is not a secret goes in `scripts/trufflehog-allowlist.txt`: its fingerprint binds the detector and
  the value, so moving the fixture later changes nothing.
- **Official plugins.** CI prepares every theme and page as its release tag would
  (`scripts/rehearse-plugin-releases.mjs`).
- **Missing runners.** When GitHub finds no macOS runner for a job,
  [`rerun-unassigned-jobs.yml`](./.github/workflows/rerun-unassigned-jobs.yml) reruns it, up to six
  attempts in all. A job that started and failed is never rerun.

### Releasing the SDKs and the CLI

The SDKs and the `cadencr` CLI have their own semver, independent of the app: an app release never sets
them to the app version, and they need not ship with one. To release one, land its version bump on `main`
with green CI, then dispatch its workflow from `main`. Each workflow:

- checks the package first, then publishes from a protected environment with required reviewers. Its checks
  are the same with `dry_run`, which only leaves the publication out: no need for a dry run before the real one;
- refuses a version that already exists.

The release skill does all of it. `/release vX.Y.Z` includes the tools that changed since their last release,
and `/release --tools [tool …]` releases only the tools. `node scripts/release-tools.mjs` shows that state on
its own.

| Artifact                                                 | Version lives in                                                        | Workflow                                       | Tag                    |
| -------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------- | ---------------------- |
| Desktop app                                              | the app manifests (bumped by the release skill)                         | `desktop-release.yml`, on pushing a `v*` tag   | `vX.Y.Z`               |
| crates.io: `cadencr-tab-backend`, `cadencr-provider-sdk` | the crate's `Cargo.toml`                                                | `crates-release.yml` (environment `crates-io`) | `<crate>-v<version>`   |
| npm: `@cadencr/tab-sdk`, `@cadencr/tab-kit`              | the package's `package.json` (tab-sdk: also `SDK_VERSION`)              | `npm-release.yml` (environment `npm`)          | `<package>-v<version>` |
| CLI `cadencr` (Linux x86_64 binary + `SHA256SUMS`)       | `packages/cli/Cargo.toml`, `packages/cli/package.json` and `Cargo.lock` | `cli-release.yml` (environment `cli-release`)  | `cli/v<version>`       |

`cli-release.yml` takes the reviewed `main`-tip SHA as input, like the development CLI workflow
(`cli-dev-release.yml`, tags `cli/vX.Y.Z-dev.<run>.<attempt>`). Its GitHub release is never marked
"Latest", so the desktop auto-updater and the landing download page keep resolving the app's release. App
releases up to `v0.14.0` also carried the CLI; their assets stay where they are.

## Commit Convention

Commits follow **[Conventional Commits](https://www.conventionalcommits.org/)**:

```
<type>(<scope>): <short imperative summary>
```

- **Types**: `feat`, `fix`, `refactor`, `chore`, `docs`, `style`, `test`, `perf`, `build`.
- **Scopes** (optional): package or area — `desktop`, `service`, `session`, `providers`, `landing`, `agent`, etc.
- One logical change per commit. Explain **why**, not just **what**, in the body when the diff is non-obvious.
- Husky runs a scoped pre-commit check (see [Pre-commit checks](#pre-commit-checks)). Do not bypass it (`--no-verify`) unless a maintainer asks.

Run `git log --oneline` in this repo for a large set of real examples.

## Pre-commit checks

`.husky/pre-commit` runs `node scripts/pre-commit.mjs`, which reads the staged
file list and runs only the checks those files can affect, several at once. It
prints one line per check, and stops everything at the first failure, with that
check's output and the exact command to rerun:

| Staged files                                                                                                                                                                                                                                                                          | Checks                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| anything                                                                                                                                                                                                                                                                              | `AGENTS.md` is in sync with `.claude/rules/`                                                                                     |
| docs only (`*.md` outside a package's `src/`, `docs/**`), except `docs/TELEMETRY.md`, which a Rust test reads                                                                                                                                                                         | nothing else                                                                                                                     |
| any other file                                                                                                                                                                                                                                                                        | root script tests, in three groups: `pnpm run test:scripts:repository`, `:publishing` and `:registry`                            |
| `packages/desktop`, `packages/landing`, `packages/brand`, `packages/tab-sdk`, `packages/tab-kit`                                                                                                                                                                                      | that package's `format:check`, `lint`, `ts-check`, `knip` through Turbo, and its tests                                           |
| desktop sources                                                                                                                                                                                                                                                                       | `vitest related --run` on the staged desktop files only                                                                          |
| desktop `vitest.config.*`, `src/test-setup*`, `src/test/**`, `package.json`                                                                                                                                                                                                           | the full desktop suite                                                                                                           |
| desktop `src/lib/shortcuts/**`, `src/shared/**`                                                                                                                                                                                                                                       | landing checks too (it imports the shortcut registry)                                                                            |
| desktop UI components, Markdown and diff parts and theme tokens that the tab kit compiles (`isReadByTabKit`)                                                                                                                                                                          | tab-kit checks too                                                                                                               |
| `packages/brand/src/**`                                                                                                                                                                                                                                                               | desktop and landing checks too, tracing desktop tests that import the brand file                                                 |
| desktop sources and Rust sources or manifests in [`PROVIDER_BOUNDARY_ROOTS`](scripts/pre-commit-plan.mjs): the service, its host and domain crates, the adapters and SDKs                                                                                                             | provider-boundary scan                                                                                                           |
| measured `.ts`, `.tsx`, `.rs` sources under `packages/*/{src,electron}`, `plugins/providers/*/src`                                                                                                                                                                                    | staged complexity check (`scripts/check-complexity.mjs --staged --base HEAD --quiet`)                                            |
| `scripts/complexity/**` (non-docs), `scripts/check-complexity.mjs`, `scripts/complexity-*.mjs`                                                                                                                                                                                        | complexity analyzer tests and staged complexity check (`--with-tests`)                                                           |
| Rust: any Cargo workspace member (`members` in the root `Cargo.toml`), `Cargo.toml`/`Cargo.lock`, `rust-toolchain.toml`, and the files outside the crates that its checks depend on (`READ_BY_RUST` and `RUST_LAUNCHERS` in [`pre-commit-inputs.mjs`](scripts/pre-commit-inputs.mjs)) | `@cadencr/service` `format:check`, `lint` (clippy), `test` for the whole Cargo workspace, and `scripts/check-cargo-features.mjs` |
| `plugins/**` except `plugins/themes/**`                                                                                                                                                                                                                                               | Cursor connector checks and tests (`check:plugin:cursor`, `test:plugin:cursor`), unless the Rust checks already run              |
| `plugins/**` except `plugins/providers/**`                                                                                                                                                                                                                                            | theme plugin checks (`test:plugin:themes`)                                                                                       |
| release scripts, `homebrew/**`, `desktop-release.yml`, `desktop-linux-release.yml`                                                                                                                                                                                                    | `pnpm run test:release-scripts`                                                                                                  |
| root tooling: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`, `.oxlintrc.json`, `.oxfmtrc.json`, `.npmrc`, `.nvmrc`, `.node-version`, `.husky/**`, `patches/**`                                                                                                | everything                                                                                                                       |

Preview the plan without running it, or force the full workspace check (also
what CI runs), which ignores the [checks that already passed](#checks-that-already-passed)
(Turbo still uses its own cache):

```bash
node scripts/pre-commit.mjs --dry-run
CADENCR_PRECOMMIT_FULL=1 git commit
```

Most checks run against your working tree, so unstaged edits in the same files
are checked too. The complexity check inspects the staged index (`--staged
--base HEAD`), so unstaged edits neither mask nor falsely trigger complexity
regressions. CI runs everything, so a scoped pass locally is not a guarantee. Its
one shortcut is the `rust` job, which skips its steps when they all passed before
on the same files and runner image (`rustJob` in
[`pre-commit-inputs.mjs`](scripts/pre-commit-inputs.mjs), key in
[`rust-job-key.mjs`](scripts/rust-job-key.mjs)).

### Checks that already passed

A check that passed is not repeated while the files it reads stay the same, so
splitting one change into several commits, or committing again after a later
check failed, only runs what is left. The hook shows these as `same`. The slow
checks work this way: Rust format, clippy and tests, the root script tests, and
`vitest related`, file by file. Turbo does the same for the JavaScript checks.

- Each check has a rule in `scripts/pre-commit-inputs.mjs` that names what it
  **never** reads; any other file, new folders included, makes it run again. When
  a Rust test starts reading a file outside its crate, add the file to
  `READ_BY_RUST` (`scripts/pre-commit-inputs.test.mjs` finds the ones named in the
  sources).
- The record is `cadencr-checks/` in Git's common directory, shared by every
  worktree. The Rust, registry and desktop tests are still repeated in each one:
  they can load its `.env`, which holds its own ports and token. An entry lasts two
  weeks; deleting the folder only makes the checks run again.
- Only the hook and `pnpm verify:commits` use the record. The commands you run
  yourself always run. `node scripts/pre-commit.mjs` on staged files checks them
  before you commit, and the commit then has nothing left to repeat.

### Interpreters

The root script tests need Python 3.11+, the complexity check pins CPython
3.10–3.14 wheels (`scripts/complexity/requirements.txt`), and the desktop tests
need the Node of `.nvmrc` (Node ≥ 25 ships its own `localStorage`, which breaks
them). The hook picks both itself, without changing your `PATH`:

- `python3` on `PATH` when it is 3.11+; otherwise the newest `python3.1x` found
  on `PATH`, then in pyenv, uv, `~/.local/bin`, Homebrew (`/opt/homebrew/bin`,
  `/usr/local/bin`) on macOS, or Linuxbrew and `/usr/bin` on Linux.
- the running `node` when it satisfies `engines.node`; otherwise the `.nvmrc`
  version installed by fnm, nvm, volta, mise or asdf.

On first use, `scripts/check-complexity.mjs` selects CPython 3.10–3.14 (checking
`python3` on `PATH` first, then versioned installs in the same locations),
creates a cached virtual environment with CI's hash-pinned wheels
(`~/.cadencr/cache/complexity/` on macOS,
`${XDG_CACHE_HOME:-~/.cache}/cadencr/complexity/` on Linux, falling back to
`.cadencr/complexity-cache/` when that directory is not writable), and reuses it
across worktrees and offline runs. Set `CADENCR_COMPLEXITY_VENV` to use an
existing virtual environment or bootstrap into a custom path instead. On
Debian/Ubuntu, install `python3.<minor>-venv` if `python3 -m venv` reports that
`ensurepip` is unavailable.

When one is replaced, the hook prints which, and the checks run with a private
directory holding only `python3` / `node` links (under
`node_modules/.cache/cadencr-toolchain/`) first on their `PATH`. It stops with
the fix when no compatible Python exists, or when the running Node is outside
`engines.node` and no compatible install is found. `pnpm run test:scripts` does the same, and
`pnpm doctor` reports the interpreter the hook will use. To run another command
the same way: `node scripts/toolchain-env.mjs -- <command>`.

### Rust tests

`pnpm --filter @cadencr/service run test` (`scripts/rust-tests.mjs`) builds the
test binaries with `cargo test --workspace`, then runs several at a time, with the
doctests beside them. It prints one line per binary and the output of those that
fail, each with the command to rerun it; `-- --nocapture` prints everything as it
comes, as CI does. For one crate or one test, use `pnpm rust -- test -p <crate>
<filter>`.

- Clippy writes to `target/clippy`. Cargo runs one build at a time per target
  directory, and clippy shares almost nothing with a test build.
- `node scripts/check-cargo-features.mjs` fails when testing `cadencr-host` or
  `cadencr-service` alone would build their dependencies with other features than
  the workspace does: both would then compile the host a second time.
- Tests commit in scratch repositories, so the test commands turn commit signing
  off for their children, whatever your Git configuration says.

### Rust test threads

Many Rust tests spawn processes and bound how long a child may take, so a
full-width suite on a machine other sessions already load starves its own
children. Every Cargo command run through `pnpm rust` or the package scripts
(the hook's Rust tests included) therefore sets `RUST_TEST_THREADS` when you
have not: every CPU while they are idle, down to half of them (at least four,
libtest's own default on a 4-CPU CI runner) as the load average takes them.
Each test binary gets that many. The hook prints the value it uses and passes it
to every step, Turbo's included. Set `RUST_TEST_THREADS` yourself, or pass `--test-threads`, to
override it.

### Intermittent test failures

1. Record the tested SHA (`git rev-parse HEAD`), any local changes, the test
   name, and the exact failing command and suite or CI shard. Include the OS,
   toolchain and relevant environment, such as the effective `RUST_TEST_THREADS`
   and concurrent load. Save the failure output or CI run link in the PR test
   plan or existing issue, and link the issue from the PR when one exists.
2. Rerun the original suite with the same SHA and local changes under comparable
   conditions. If an isolated run helps narrow the cause, record its command and
   result separately from the suite rerun. An isolated pass only establishes
   that the test can pass on its own. A failure and a pass in comparable suite
   runs support classifying the failure as intermittent. Keep the classification
   open if the evidence is unclear.
3. Fix the cause and keep the test in the suite. Rerun the affected suite under
   the conditions that exposed the failure, and record the fixed SHA, command
   and results alongside the original evidence. Mark the classification fixed
   when the change addresses the observed cause and the affected suite passes
   under comparable conditions. Link the fix in the existing issue, if any, and
   follow the [issue lifecycle](#issue-lifecycle).

### Disk space

Steps that compile the Rust workspace (Rust clippy and tests), `pnpm dev:precompile`, `pnpm build`,
`pnpm build:local` and `pnpm test` stop first when less than 10 GiB is free on
the checkout's volume, and print what to clean (`pnpm rust:storage`,
`pnpm rust:prune`). Set `CADENCR_MIN_FREE_DISK_GIB` to change the threshold
(`0` disables the check).

### Verifying a series of commits

Before you push several commits, check each one on its own the way the hook
would have:

```bash
pnpm verify:commits                       # main..HEAD
pnpm verify:commits -- origin/main..HEAD --keep-going
pnpm verify:commits -- HEAD~3..HEAD --full
pnpm verify:commits -- --dry-run          # list the commits and their plans
```

It creates one temporary detached worktree (under the system temp directory, or
`CADENCR_VERIFY_DIR`, for instance when `/tmp` is RAM-backed), checks out each
commit in turn, installs dependencies when the lockfile changes, routes the
files the commit changed with this checkout's `scripts/pre-commit.mjs`, runs
those steps in the commit's tree with its own scripts (except the
[ones that already passed](#checks-that-already-passed), unless you pass
`--full`), prints a summary, and
removes the worktree, also after a failure or Ctrl-C. Your checkout, branch,
index, uncommitted edits and `target/` are never touched: Rust builds go to
`target/verify-commits`, kept between runs (the first one builds the
dependencies; `pnpm rust:clean` removes it with the rest of `target/`).
Without `--keep-going` it stops at the first failing commit; Ctrl-C always
stops the series. Free space is checked on both volumes first.

## Pull Request Process

1. **Target the active version branch.** Contributor PRs are opened against the upcoming release branch
   (for example, `release/0.10`), never against `main` — see [Branching](#branching). Only maintainers push to
   `main`, for promotions, urgent fixes, and release prep.
2. **Open early.** Draft PRs are welcome for feedback before the work is final.
3. **Use the PR template.** It prompts for summary, motivation, and a test plan.
4. **Keep PRs focused.** A PR should be reviewable in one sitting. Split large changes.
5. **CI must be green** — lint, typecheck, tests, knip, and format checks all pass. `ci.yml` runs them as
   parallel jobs: `rust`, `web`, `vitest` (sharded), `scripts`, `electron` (Ubuntu and macOS), `plugins`,
   `secrets`, `artifacts` and `tab-template`; the required `Pre-commit checks` status passes only when all of them do.
6. **Link the issue.** Use `Closes #123`, `Fixes #123`, or explain why there is no issue.
7. **Show visible changes.** Include screenshots or recordings for UI changes.
8. **Merge with `--no-ff`.** Branches land as a merge commit (`git merge --no-ff`), never squashed or
   fast-forwarded, so the history keeps each reviewed commit and the merge commit groups them. Every
   commit on the branch must therefore follow Conventional Commits on its own. Rebase onto the target
   branch first (step 3 of [Day-to-day work](#day-to-day-work)) so the merge carries no conflict
   resolution. Promotions from a version branch to `main` work the same way.

For a bugfix, include a test that fails without the fix. For a feature, include a test that exercises the new behavior end-to-end when practical.

---

## Notes

- `.env` files under `packages/*/` are local-only and must never be committed. They are covered by `.gitignore`.
- Questions? Open a [discussion](https://github.com/merkr-software/cadencr/discussions) or a draft issue.
