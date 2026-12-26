# Independent official plugin releases

## TypeScript LSP publication — 2026-11-04

The author pin (`scripts/official-plugin-author-cli.env`) selects the qualified
CLI. The approved author policy and protected `official-plugin-publication`
environment govern publication. Source, policy, account, repository identity,
exact request digest and environment protections are rechecked independently by
the inspection and publication jobs; no protection or author authority is changed.

The allowlisted `typescript-language-server` package uses the separate tag
`lsp-typescript-language-server-v<version>`, not a desktop `v*` tag. It is prepared from
its [tracked source lock](lsp/typescript-language-server/README.md) and the
[archive CI builds](#built-payloads) with the reviewed digest.
The preparer verifies every locked regular file before the shared Rust CLI packs
each declared target twice and compares the result with the qualified bytes.
Neither the server nor any candidate script executes during publication.

Use the manual `official-plugin-author.yml` workflow with the actual primary
source commit, its existing exact tag, and a zero request digest for inspection.
Review the reconstructed inputs, then publish with the exact inspected digest
through the unchanged protected environment. The author job reconstructs again
from Git blobs and the named build; the inspection artifact is never a publication input.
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
A provider can also publish [listing media](#native-providers).
See [Protected manual author workflow](#protected-manual-author-workflow) for
concurrency scoping and parallel approval limits.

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
| `files.<destination>.built`   | `true` for a file CI builds; see [Built payloads](#built-payloads)     |
| `closed_directories`          | Exact runtime subtrees: extra/missing files fail rather than disappear |
| `media` (optional)            | Reviewed listing media blobs; see [Listing media](#listing-media)      |
| `publication` (top level)     | `APPROVED` only through a reviewed change; preparation never sets it   |

Themes have exact closed `theme.json` trees. Explicit readme/license/icon blobs
are included. Author scripts, tests and dependencies are not payload.
Changing a mapped byte or source mode requires a reviewed policy digest update.

Custom tabs and pages use the same mechanism with **already compiled**, reviewed
web assets and a `tab.json`. The official pages (`plugins/pages`) have CI compile
their `dist/` ([Built payloads](#built-payloads)); no tab identity is allowlisted
here. Any necessary arbitrary compilation must happen separately in
an isolated unprivileged job, without signing/publication credentials.

### Built payloads

A payload file marked `"built": true` in the policy is one CI produces, so
Git ignores it. The policy still reviews its SHA-256 and mode: a build supplies
bytes, never authority. The 25 language servers use this for `bundle.tar.gz`, the
official pages for their `dist/`.

```json
"bundle.tar.gz": { "sha256": "<sha256>", "mode": "100644", "built": true }
```

1. Pushing the reviewed tag starts the build workflow of its kind, which has no
   credential and retains the artifact `official-plugin-built-<commit>` for 30 days.
   - A page (`plugins/page-<id>/v<version>`): the `page` job of
     [`official-plugin-release.yml`](../.github/workflows/official-plugin-release.yml)
     compiles it from its sources and the lockfile, and fails when a digest differs
     from the policy. The preparation job then packs those files.
   - A language server (`lsp-<id>-v<version>`):
     [`lsp-catalog-qualification.yml`](../.github/workflows/lsp-catalog-qualification.yml).
     builds that one server from its locked sources with the pinned released CLI, fails
     when a digest differs from the policy, and runs the real features on the four hosts.
2. The author workflow takes the ID of that run as `build_run`. Both of its jobs
   check that the run succeeded, for this workflow, this repository and exactly the
   tagged commit, then download the archives as inert data.
3. The preparer requires exactly the reviewed digests, one regular file each, and
   refuses a built file that Git also tracks.

If the artifact has expired, dispatch the language server's workflow again **on the
tag**, and use the new run; for a page, re-run all the jobs of its tag's run. To prepare offline, pass a folder of files named by their SHA-256
as the last argument of `scripts/official-plugin-release.sh`.

The first published versions (`0.1.0`, and `0.1.1` for `tsgo` and TypeScript) predate
this: Git tracks their archive at their tag, which has no build run. The next version of
each server uses the build.

A page's digests change with its sources, and with the kit, the SDK, the desktop
components they share and the build tools. "Official pages match their sources" fails in
CI until `pnpm update:plugin:pages` has recorded them.

For a language server, when a recipe or a source changes, the "Reviewed digests" job of the pull request
fails and its summary lists the new digests. Review them, then update
`package-template.json` and `release-policy.json` with the `package-template.json`
of the `lsp-held-candidates-*` artifact.

Two changes need more:

- **TypeScript** has no recipe: the packaging job itself refuses other bytes, and its
  diagnostics artifact holds the new values. Update `PUBLISHED_TYPESCRIPT_SHA256`
  (`scripts/lsp-catalog-qa/handoff.py`) with the policy and the template.
- **The CLI pin.** A pull request builds with the CLI of its own sources, while a release
  tag uses the pinned one. After moving `scripts/cli-qualification.env`, dispatch the
  workflow on the branch with `cli_mode: released`, and take digests only from that run.

Digests that change without a recipe or a source change mean that the pull request's own
CLI packs differently. Do not copy them: release that CLI and move the pin first.

To let CI build another plugin kind, name its workflow in `BUILD_WORKFLOWS`
(`scripts/official_plugin_built.py`) and have it retain the same artifact. A kind
whose tag starts `official-plugin-release.yml` must also pass the folder there.

### Canonical output

Every kind packs twice through the shared Rust CLI; exact archive bytes and
receipts must match. Providers support all explicitly declared target archives.
`pack-tab --package` additionally binds the compiled runtime manifest to the full
marketplace identity. Final schema-2 `package.json` and `submission.json` pass
Rust's shared `plan-publication` validation, including source repository/tag.
No Python/JavaScript registry-validator or archive implementation is introduced.

Public output contains every archive, any reviewed listing-media image,
`SHA256SUMS`, full `package.json`, full `submission.json` and source-bound
`release.json`. The latter is a preparation receipt, **not** a substitute for
registry-consumable package metadata. CLI logs, local paths, environment and
private scratch are excluded. Namespaced source-tag URLs are canonical encoded
GitHub Release URLs validated by shared Rust rules.

The source templates record known identity/license/runtime facts, the official
publisher (`cadencr`) and the first compatible desktop (`min_app_version`). Archive
URLs and digests stay `PENDING` placeholders: the preparer derives the real values
from the tag. Do not invent compatibility versions to make a job pass.

There is no fixed platform matrix. A provider template declares in
`distribution.binary` only the OS/architecture targets it really supports, and the
marketplace filters by the user's platform. `payloads` in `release-policy.json` and
the template's `distribution.binary` must name the same targets, and a target is
added only after its own native qualification passed.

### Listing media

A plugin release may carry the icon and gallery its marketplace listing shows.
Media is opt-in per policy entry: an entry without `media` prepares the same bytes
as before, and media files present in the source but not declared are ignored.

The source is `plugins/media/<kind>-<id>/media.json` with its images beside it:

```json
{
  "schema_version": 1,
  "target": { "kind": "theme", "id": "ember" },
  "icon": { "path": "icon.png" },
  "gallery": [{ "path": "gallery-1.webp", "caption": "Conversation view in Ember" }]
}
```

The policy entry reviews the manifest and every image as payload-style blobs,
keyed by their path relative to the manifest's directory:

```json
"media": {
  "manifest": "plugins/media/theme-ember/media.json",
  "files": {
    "media.json": { "sha256": "<sha256>", "mode": "100644" },
    "icon.png": { "sha256": "<sha256>", "mode": "100644" },
    "gallery-1.webp": { "sha256": "<sha256>", "mode": "100644" }
  }
}
```

- `manifest` is exactly `plugins/media/<kind>-<id>/media.json`. The directory is
  closed: its tracked files are exactly `files`, which are exactly the manifest
  and the images it names. Each is a regular non-executable (`100644`) Git blob
  with the reviewed SHA-256; symlinks, submodules, hidden paths and `..` fail.
- The manifest's `target` names the policy entry's kind and id. It declares an
  `icon`, a `gallery` of one to eight images, or both; only gallery images take a
  `caption` (1 to 160 characters, not blank, no control characters).
- Images are PNG, JPEG or WebP, never SVG. The preparer reads the type and
  dimensions from the file header only, as `registry-core`'s `media/image.rs`
  does, and the lowercase extension (`.png`, `.jpg`/`.jpeg`, `.webp`) must match
  that type. The icon is square, 64 to 2048 px and at most 1 MiB. Each gallery
  image is at most 8 MiB and 8192 px on each side.
- All of this is checked from the same bounded Git batch as payloads, before the
  CLI runs. A failure leaves no output.

Each image becomes a release asset named after its slot, with the canonical
extension of its type (`png`, `jpg` or `webp`):

| Image                               | Release asset             |
| ----------------------------------- | ------------------------- |
| `icon`                              | `media-icon.<ext>`        |
| `gallery[n - 1]`, in manifest order | `media-gallery-<n>.<ext>` |

- The assets sit beside the archives and follow them in `SHA256SUMS`.
  `release.json` lists them as `media: [{slot, name, sha256, size}]`.
- `submission.json` gains a top-level `media: {icon?, gallery?}`. Each image has
  `url`, `sha256`, `size`, `media_type`, `width`, `height` and, for gallery images,
  its `caption`. The URL is an asset of the source tag release, built like archive
  URLs: `https://github.com/merkr-software/CadencR/releases/download/<url-encoded tag>/<asset>`.
  `package.json` does not change: media is not package metadata.
- The protected author stage binds each media asset from `release.json` and
  appends it to the request's `additional_archives`, after the archives, so
  `publish-release` uploads it to the same release. The engine takes at most
  fourteen additional assets.

Media ships with a plugin version: the policy and the media blobs are read from
the tagged source commit, so changing them needs a new version tag.

#### Native providers

Cursor and Antigravity do not use `release-policy.json`. Their reviewed home is
`MEDIA` in `scripts/native_provider_release_prepare.py`, beside the `PROVIDERS`
and `RELEASE_NOTES` tables the trusted `main` author job already reads. It maps
the provider id to a declaration of the same shape, for
`plugins/media/provider-<id>/media.json`:

```python
MEDIA = {"cursor": {"manifest": "plugins/media/provider-cursor/media.json",
                    "files": {"media.json": {"sha256": "<sha256>", "mode": "100644"}, ...}}}
```

The native preparer reads the media blobs at the reviewed source commit with the
same shared rules, before it packages anything. It writes the same asset names
beside the four archives, adds the same `media` to `submission.json` and appends
the assets to `request.json`'s `additional_archives` after the archives. The
protected `cursor-provider-author.yml` jobs then inspect and publish that request
unchanged. A provider without a `MEDIA` entry prepares the same bytes as before.

#### Activating listing media

The pinned CLIs (`0.15.11` in
`tooling/marketplace-registry/ci/released-cli.env`,
`scripts/cli-qualification.env`, and `scripts/official-plugin-author-cli.env`)
support submission media. The 11 official themes, `typescript-language-server`,
`cursor`, and `antigravity` declare reviewed `media` entries bound to the
committed files under `plugins/media/`.
`scripts/official-plugin-media.test.mjs` (policy entries) and
`scripts/test_native_provider_release.py` (`MEDIA`) verify every declared digest
and require media-capable CLI pins (`> 0.15.9`).

To add or update listing media on a plugin later, commit the updated files under
`plugins/media/<kind>-<id>/`, update its reviewed digests in
`plugins/release-policy.json` (or `MEDIA` in
`scripts/native_provider_release_prepare.py`), and release a new plugin version.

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
provider/theme/tab/LSP Git objects as data and never executes candidate scripts. The only
artifact it accepts from another run holds [built payloads](#built-payloads), whose digests
the trusted policy already reviews. Both jobs independently reconstruct the same source-bound request.

| Dispatch input   | Meaning                                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `source_commit`  | Exact reviewed full commit containing approved plugin source/policy                                               |
| `tag`            | Existing allowlisted `plugins/<kind>-<id>/v<version>` or `lsp-<id>-v<version>` tag at that commit                 |
| `request_sha256` | Sixty-four zeros inspect only; the emitted digest confirms a later run                                            |
| `build_run`      | Run ID of the tag's successful build, required for a language server or a page and refused for a plugin without built files |

Publication is conditional on the exact reconstructed digest and a separate
`official-plugin-publication` environment. The author secret is available only to
the final CLI step; catalog signing and registry submission are not included.
Unknown/unapproved plugin identities are refused. Custom-tab shipping remains
gated on the source metadata, runtime/conformance and authority decisions.
Inspection exports public inputs for human review only; publication reconstructs
every byte independently and never consumes those uploaded artifacts.

`official-plugin-author.yml` scopes concurrency per `tag`
(`official-plugin-author-${{ inputs.tag }}`, `cancel-in-progress: false`), separate
from `cursor-provider-author.yml` (`cursor-provider-author-${{ inputs.provider }}`).
Distinct plugins can therefore run inspection and queue their
`official-plugin-publication` deployments in parallel (each workflow run still
requires its own GitHub deployment approval), while a second dispatch for the
same tag or provider queues behind the active run (do not queue more than one
pending run per target, as GitHub Actions cancels intermediate pending runs in
the same concurrency group).

Because all publication jobs share `CADENCR_AUTHOR_GITHUB_TOKEN`, size and space
approval waves by **total GitHub write requests**, not plugin count alone: each
publication performs `2 + asset_count` writes (draft creation, one upload per
archive/metadata/media asset, and draft promotion — e.g. 4 writes for a theme,
6 for an LSP, 7 for a native provider, up to 17 with listing media). Keep each
concurrent wave well under GitHub's 80 content-generating requests/minute limit
(for example, at most ~30–40 total writes per wave) and wait for a wave to finish
(spacing consecutive waves by at least 60 seconds when near the per-minute
budget) before approving the next. On failure, the publish step surfaces only a
sanitized error code (`*_ERROR_CODE`) and any numeric `Retry-After` duration
(`*_RETRY_AFTER_SECONDS`). If rate limited (`PUBLICATION_RELEASE_RATE_LIMITED`),
honor the reported `Retry-After` duration (or wait at least 60 seconds if none
is reported) and inspect the remote draft before retrying with the exact same
confirmed digest (clean drafts reconcile idempotently; remove any incomplete
uploaded asset first). Multi-page `find_release` ID deduplication and HTTP `403`
rate-limit / `Retry-After` classification take effect in the author workflows
once a CLI release containing them is qualified and pinned.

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
A language server also needs its [built payloads](#built-payloads) folder as last argument.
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
