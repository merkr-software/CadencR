# Tools release flow

Used on its own by `--tools`, and by the steps of an app release that name it. The
[release skill](SKILL.md#working-on-your-own) says what you may do without asking.

The **tools** are the artifacts released on their own semver, independently of the app (see "Releasing the SDKs and the CLI" in `CONTRIBUTING.md`):

| Tool                   | Package                                        | Version lives in                                                      | Workflow and input                                   | Tag                           |
| ---------------------- | ---------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------- |
| `cadencr-tab-backend`  | crates.io `cadencr-tab-backend`                | `packages/tab-backend-sdk-rs/Cargo.toml`, `Cargo.lock`                | `crates-release.yml`, `crate=cadencr-tab-backend`    | `cadencr-tab-backend-vX.Y.Z`  |
| `cadencr-provider-sdk` | crates.io `cadencr-provider-sdk`               | `packages/provider-plugin-sdk-rs/Cargo.toml`, `Cargo.lock`            | `crates-release.yml`, `crate=cadencr-provider-sdk`   | `cadencr-provider-sdk-vX.Y.Z` |
| `tab-sdk`              | npm `@cadencr/tab-sdk`                         | `packages/tab-sdk/package.json` and `SDK_VERSION` in `src/version.ts` | `npm-release.yml`, `package=tab-sdk`                 | `tab-sdk-vX.Y.Z`              |
| `tab-kit`              | npm `@cadencr/tab-kit`                         | `packages/tab-kit/package.json`                                       | `npm-release.yml`, `package=tab-kit`                 | `tab-kit-vX.Y.Z`              |
| `cli`                  | GitHub release (Linux x86_64 `cadencr` binary) | `packages/cli/Cargo.toml`, `packages/cli/package.json`, `Cargo.lock`  | `cli-release.yml`, `source_commit=<origin/main SHA>` | `cli/vX.Y.Z`                  |

`node scripts/release-tools.mjs [--ref <ref>] [--json] [tool ...]` reports, at `origin/main` by default, each tool's state:

- `first-release`: never released.
- `ready`: its version was bumped and no release carries it yet.
- `needs-bump`: its version is released and shipped code changed since.
- `up-to-date`: its version is released and nothing shipped changed since.

For each tool that changed, it also lists the commits since its last release. It reports version records that disagree as `PROBLEM`. App releases up to `v0.14.0` also shipped the CLI, so they count as CLI releases. The script is read-only: run `git fetch --tags origin` first.

## T1. Detect

- Run `git fetch --tags origin`, then `node scripts/release-tools.mjs [tool ...]` with the tool ids from `$ARGUMENTS` (all of them when none is given). Pass `--ref HEAD` when `main` has commits that are not pushed yet.
- Every tool in another state than `up-to-date` ships. If none is left, say that every tool is up to date; with `--tools`, that ends the release.
- Resolve every `PROBLEM` line first: those records must agree before a release. Fix them in the bump (T3).
- A `needs-bump` CLI whose only commits touch `Cargo.lock`, tests or crates outside its build does not ship. Check with `pnpm rust -- tree -p cadencr-cli -e normal,build -i <crate>`.

## T2. Choose the versions

- For each tool, read the listed commits and their diffs, restricted to its paths. Name what changed for its users: its public API, its behavior, its packaged files. Keep that as the one-line reason given at the stop.
- `first-release` and `ready`: the version is already set; keep it, unless the changes call for another one.
- `needs-bump`: take the next version with semver.
  - From 1.0.0: a breaking change bumps the major, a new feature the minor, anything else the patch.
  - Before 1.0.0: a breaking change bumps the minor, anything else the patch.
  - For the crates, a breaking change is anything `cargo semver-checks` would flag: a removed or renamed public item, a changed signature, a new required trait method, a public field added to a struct users build, a raised MSRV. For the npm packages, it is a removed or changed export, a changed peer dependency, or a changed protocol. For the CLI, it is a removed or renamed command, flag or output field.

## T3. Bump

- Run `pnpm release:prepare --tool <id>=<version>` with one `--tool` per tool (in an app release, step 5 has done it). It changes only their version records, then refreshes the lockfiles and the digests of the official pages, which bundle the tab SDK and kit.
- A bump of `cadencr-provider-sdk` that leaves the requirement of the connectors fails there: first raise it in `plugins/providers/*/Cargo.toml`.
- When a bump leaves the requirement written in the docs and examples, update those too (for example `0.1` to `0.2`). Find them with `git grep -nE 'cadencr-tab-backend|cadencr-provider-sdk|@cadencr/tab-(sdk|kit)' -- docs examples packages/*/README.md packages/landing/src/pages/docs`.
- When it names an official page that changed, because the tab SDK or kit or a component it shares with the desktop moved, add that `--plugin page-…` and run it again. The page then ships too, through [PLUGINS.md](PLUGINS.md) from P3.
- Check with `node scripts/release-tools.mjs --ref HEAD [tool ...]`: every bumped tool must be `ready`, with no `PROBLEM`. Also run `node --test scripts/cli-version.test.mjs` when the CLI moved.
- With `--tools`, commit as `chore(release): release <tool> X.Y.Z[, <tool> X.Y.Z…]` and land it on `main` as in [step 6](SKILL.md#6-land-it-on-main).

## T4. Bring each one to its gate

Once `node scripts/release-ci-status.mjs origin/main` exits 0, dispatch every tool in parallel, once each:

```bash
gh workflow run crates-release.yml --ref main -f crate=cadencr-tab-backend -f dry_run=false
gh workflow run npm-release.yml --ref main -f package=tab-sdk -f dry_run=false
gh workflow run cli-release.yml --ref main -f source_commit="$(git rev-parse origin/main)" -f dry_run=false
```

- No dry run first. The checks are the same in both cases and run before the publish job, which then waits for the developer in its protected environment (`crates-io`, `npm`, `cli-release`): a run that fails them publishes nothing.
- Keep the run URL each dispatch prints (`gh` 2.93+). With an older `gh`, find it with `gh run list --workflow <file> --branch main --event workflow_dispatch --json databaseId,displayTitle,url,createdAt`.
- When the CLI is among them, push nothing to `main` until its run has ended, approval included: it refuses to publish from a commit that is no longer the tip. If a fix has to land, cancel its run first, and dispatch it again once the new CI is green.
- On a failure, read `gh run view <id> --log-failed`, fix the cause on `main`, wait for its CI and dispatch again.

The five tools do not depend on one another. Outside this repository, the custom-tab examples build against `cadencr-tab-backend` from crates.io: it must be out before anyone is told to try them.

## T5. Verify

- The tag exists: `git ls-remote --tags origin <tag>`.
- The package is out:
  - a crate: `curl -s -A cadencr-release -o /dev/null -w '%{http_code}' https://crates.io/api/v1/crates/<crate>/<version>` prints `200` (crates.io answers 403 to the default client name of `curl`);
  - an npm package: `npm view @cadencr/<package>@<version> version` prints the version;
  - the CLI: `gh release view cli/v<version> --json isDraft,isPrerelease,assets,url` shows a release that is not a draft, with assets, and `gh api 'repos/{owner}/{repo}/releases/latest' --jq .tag_name` still names an app version.
- Run `git fetch --tags origin && node scripts/release-tools.mjs`: every released tool is now `up-to-date`.
