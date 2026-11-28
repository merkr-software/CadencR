# Independent official plugin releases

## TypeScript LSP publication — 2026-11-04

The author pin (`scripts/official-plugin-author-cli.env`) selects the qualified
CLI. The approved author policy and protected `official-plugin-publication`
environment govern publication. Source, policy, account, repository identity,
exact request digest and environment protections are rechecked independently by
the inspection and publication jobs; no protection or author authority is changed.

The allowlisted `typescript-language-server` package `0.1.0` uses the separate tag
`lsp-typescript-language-server-v0.1.0`, not a desktop `v*` tag. It is prepared from
[tracked canonical payload and source lock](lsp/typescript-language-server/README.md).
The preparer verifies every locked regular file before the shared Rust CLI packs
each declared target twice and compares the result with the qualified bytes.
Neither the server nor any candidate script executes during publication.

Use the manual `official-plugin-author.yml` workflow with the actual primary
source commit, its existing exact tag, and a zero request digest for inspection.
Review the reconstructed inputs, then publish with the exact inspected digest
through the unchanged protected environment. The author job reconstructs from
Git blobs again; uploaded inspection or QA artifacts are never publication inputs.
The CLI uploads the three archives and full `package.json` metadata.

This is package publication only: minimum app `0.16.1`, production catalog LSP
admission, revocation-feed activation and application release remain distinct.
The prepared Node bundle retains both upstream license notices and requires an
existing Node.js >=20; runtime qualification used Node.js `22.19.0` on Linux,
macOS ARM and macOS Intel. Packaged-client lifecycle, native server distribution
and the minimum macOS version remain separate qualification work.

## Scope

- Tags: `plugins/theme-graphite/v0.1.0`,
  `plugins/theme-ember/v0.1.0`, `plugins/theme-fjord/v0.1.0`,
  `plugins/theme-cadencr-{mono,cobalt,amber,violet}-{dark,light}/v0.1.0`.
- Never use desktop `v*` tags. Plugin versions do not change app versions.
- `release-policy.json` records the explicit source identities, independent versions
  and reviewed blob mappings. Source templates carry full registry metadata.
- This preparation adds no tags, releases, registry entries or marketplace activation.

## Preparation contract

### Compiled providers

Cursor and Antigravity use the
[native provider build workflow](../.github/workflows/cursor-provider-build.yml)
and its [protected author workflow](../.github/workflows/cursor-provider-author.yml).
The native build selects one provider and tests the exact distribution binary on
macOS (Apple silicon and Intel) and Linux (ARM64 and x86-64). The pinned CLI packs
the four native payloads and validates the source-bound marketplace metadata.

Dispatch the protected author workflow with `provider`, the reviewed
`source_commit` on `main`, the successful native `build_run` for that commit,
and sixty-four zeros for `request_sha256`. The reviewed provider tag
`plugins/provider-<id>/v<version>` must resolve to the same commit. Review the
inspection inputs, then confirm the exact digest through the same protected
environment. Both jobs independently verify build provenance, source files,
and qualification evidence and repackage the payloads without executing them.
The upload publishes source release assets; registry submission and signing
follow the [registry contribution flow](../tooling/marketplace-registry/AUTHORING.md).

### Tracked payloads

The trusted preparer reads candidate **Git blobs only**. It never imports, invokes
or builds a contributor script, launcher, tab bundle or provider binary. Only the
checksum-pinned released Rust CLI executes; there is no qualification-pin or
source-build fallback in production.

`release-policy.json` schema `2` is the explicit allowlist, not tag matching:

| Field                         | Meaning                                                                |
| ----------------------------- | ---------------------------------------------------------------------- |
| `plugins.<kind>-<id>`         | Exact official identity and independent source version                 |
| `source_path`, `package`      | Tracked source root and full schema-2 package template                 |
| `preparation: READY`          | Source mapping recorded; **not** legal/native/publication approval     |
| `payloads.<target>.directory` | Source root for reviewed payload blobs                                 |
| `files.<destination>`         | SHA-256 and output mode; optional source path and exact source mode    |
| `closed_directories`          | Exact runtime subtrees: extra/missing files fail rather than disappear |
| `publication` (top level)     | `APPROVED` only through a reviewed change; preparation never sets it   |

Themes have exact closed `theme.json` trees. Explicit readme/license/icon blobs
are included. Author scripts, tests and dependencies are not payload.
Changing a mapped byte or source mode requires a reviewed policy digest update.

Custom tabs use the same mechanism with **already compiled**, reviewed tracked
web assets and a `tab.json`; no production tab identity/source is selected or
allowlisted here. Any necessary arbitrary compilation must happen separately in
an isolated unprivileged job, without signing/publication credentials. Build-job
artifacts are not publication authority and are never downloaded by author jobs.
The reviewed compiled blobs must be source-bound before trusted reconstruction.

All three kinds pack twice through the shared Rust CLI; exact archive bytes and
receipts must match. Providers support all explicitly declared target archives.
`pack-tab --package` additionally binds the compiled runtime manifest to the full
marketplace identity. Final schema-2 `package.json` and `submission.json` pass
Rust's shared `plan-publication` validation, including source repository/tag.
No Python/JavaScript registry-validator or archive implementation is introduced.

Public output contains every archive, `SHA256SUMS`, full `package.json`, full
`submission.json` and source-bound `release.json`. The latter is a preparation
receipt, **not** a substitute for registry-consumable package metadata. CLI logs,
local paths, environment and private scratch are excluded. Namespaced source-tag
URLs are canonical encoded GitHub Release URLs validated by shared Rust rules.

The source templates record known identity/license/runtime facts, the official
publisher (`cadencr`) and the first compatible desktop (`min_app_version`). Archive
URLs and digests stay `PENDING` placeholders: the preparer derives the real values
from the tag. Do not invent compatibility versions to make a job pass.

There is no fixed platform matrix. A provider template declares in
`distribution.binary` only the OS/architecture targets it really supports, and the
marketplace filters by the user's platform. `payloads` in `release-policy.json` and
the template's `distribution.binary` must name the same targets, and a target is
added only after its own native qualification passed.

## Publication gate

The tag workflow is preparation-only. Publication goes through the manual author
workflow below, gated by both `APPROVED` policies, the pinned author CLI and the
protected environment. Signing and publication must use the shared released Rust
CLI and revalidate the exact artifact and source binding; do not introduce an
alternate JavaScript publication path.

## Shared original-author engine

`cadencr-registry-publisher::author_release` now owns the original-author GitHub
inspection, content-bound draft publication and reconciliation state machine.
The desktop service delegates to this same library while retaining credentials,
project/database access, confirmation and operation journaling in the service.
Registry mirrors and signed catalog publication remain distinct operations.

The shared engine preserves the connected account, numeric repository identity,
exact source-tag commit, notes, binding digest and every expected archive/metadata
asset. It supports namespaced tags such as `plugins/theme-graphite/v0.1.0`, without
allowing slashes in asset names. Fixture tests cover interrupted writes, exact
read-only retries, changed sources and safe tag URL encoding.

The CLI now exposes two thin commands over that engine:

```sh
cadencr plugin inspect-release --request request.json --directory /canonical/artifacts
cadencr plugin publish-release --request request.json --directory /canonical/artifacts \
  --confirm-request-sha256 <reviewed-exact-request-digest>
```

- Inspection is fully local and needs no token. Its single JSON receipt contains
  the reviewed request and its exact-byte SHA-256, never local filesystem paths.
- Publication validates the request, content digests and confirmation before
  reading `CADENCR_AUTHOR_GITHUB_TOKEN`. Retry the same request after an unknown
  result; the shared engine reconciles the existing draft or published release.
- Portable schema `1` binds repository/account/numeric repository ID, tag/source
  commit, notes/prerelease and every asset's safe basename, byte size and digest.
  Unknown fields, unsafe paths, symlinks, duplicate names and oversized inputs fail.
- `metadata` is opaque to this low-level engine; the official preparer supplies
  Rust-validated full `package.json`, not its `release.json` receipt. This command grants no signing or registry authority.

## Protected manual author workflow

`official-plugin-author.yml` runs only from trusted `main`. It reads candidate
provider/theme/tab Git objects as data and never executes candidate scripts or accepts artifacts
from another run. Both jobs independently reconstruct the same source-bound request.

| Dispatch input   | Meaning                                                                  |
| ---------------- | ------------------------------------------------------------------------ |
| `source_commit`  | Exact reviewed full commit containing approved plugin source/policy      |
| `tag`            | Existing allowlisted `plugins/<kind>-<id>/v<version>` tag at that commit |
| `request_sha256` | Sixty-four zeros inspect only; the emitted digest confirms a later run   |

Publication is conditional on the exact reconstructed digest and a separate
`official-plugin-publication` environment. The author secret is available only to
the final CLI step; catalog signing and registry submission are not included.
Unknown/unapproved plugin identities are refused. Custom-tab shipping remains
gated on the source metadata, runtime/conformance and authority decisions.
Inspection exports public inputs for human review only; publication reconstructs
every byte independently and never consumes those uploaded artifacts.

Changing the publication authority requires explicit review of:

- The exact author CLI binary, qualified before
  `scripts/official-plugin-author-cli.env` names its version/tag/checksum.
- Review `scripts/official-plugin-author-policy.json`: numeric repository ID,
  expected author account, binary/pin digests and qualification evidence digest.
  Add `scripts/official-plugin-author-qualification.json` only after real binary
  qualification; its exact-byte digest and CLI version/checksum must match the
  policy. This reviewed summary is an attestation, not an automated certification.
- Both that policy and `plugins/release-policy.json`. `APPROVED` is an explicit
  reviewed decision, never a state set by preparation or workflow dispatch.
- Provision the protected environment with reviewers, no self-approval or admin
  bypass, and `main`-only deployment rules; the workflow must not create it.
  Pin its numeric `environment_id` and explicitly review
  `admin_bypass_reviewed_disabled`. Runtime checks verify the existing environment,
  reviewers and branch rules. GitHub's documented response omits the admin-bypass
  setting, so its absence requires this reviewed attestation bound to that ID;
  an explicit API value enabling bypass is always rejected.
- Store a separately scoped user/bot credential matching the pinned account as
  `CADENCR_AUTHOR_GITHUB_TOKEN`. The engine authenticates via `GET /user`; the
  automatic Actions installation token is not a substitute. See
  [GitHub's supported user-token types](https://docs.github.com/en/rest/users/users#get-the-authenticated-user).

## Offline qualification preparation

`sh scripts/official-plugin-release.sh --qualification <repo> <commit> <tag> <new-absolute-output>`
uses the existing qualification pins and labels the output `authority: qualification`.
This explicit read-only mode grants no production signing or publication authority;
the tag workflow never enables it. It still requires an existing source-bound tag.

## Repository authority and private scratch

Both modes require the checkout origin to identify `merkr-software/CadencR`.
Production also requires matching `GITHUB_REPOSITORY`, `GITHUB_SHA` and
`GITHUB_REF` tag context; qualification requires no GitHub execution context and
never grants production authority. Public metadata records the canonical repository
identity, never the local checkout path.

Preparation uses a private scratch directory for staged payloads, the CLI home,
and subprocess temporary files. The command removes this directory on success
or failure. On failures with CLI diagnostics, it saves up to 64 KiB in an
owner-only `official-plugin-diagnostics-*.log` beside the requested output and
reports the log path on stderr. A nonzero CLI exit also reports the command
stage and a stable error code. Review and remove the private log locally.
