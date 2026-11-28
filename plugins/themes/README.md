# Official Cadencr theme plugins

## Themes

| Theme                | Appearance | Palette                                                                             | Candidate version |
| -------------------- | ---------- | ----------------------------------------------------------------------------------- | ----------------- |
| Graphite             | Dark       | Cool charcoal with blue actions                                                     | `0.1.0`           |
| Ember                | Dark       | Warm charcoal with copper actions                                                   | `0.1.0`           |
| Fjord                | Light      | Cool paper with deep-blue actions and dark editor/terminal surfaces                 | `0.1.0`           |
| CadencR Mono Dark    | Dark       | CadencR Dark in neutral monochrome graphite, charcoal, and crisp bone-white actions | `0.1.0`           |
| CadencR Mono Light   | Light      | CadencR Light in neutral monochrome alabaster, cool gray, and carbon-black actions  | `0.1.0`           |
| CadencR Cobalt Dark  | Dark       | CadencR Dark with cool obsidian-slate surfaces and electric cobalt blue actions     | `0.1.0`           |
| CadencR Cobalt Light | Light      | CadencR Light with cool ice-white paper and deep precision cobalt blue actions      | `0.1.0`           |
| CadencR Amber Dark   | Dark       | CadencR Dark with warm obsidian-stone surfaces and burnished amber gold actions     | `0.1.0`           |
| CadencR Amber Light  | Light      | CadencR Light with warm alabaster paper and rich burnished ochre-amber actions      | `0.1.0`           |
| CadencR Violet Dark  | Dark       | CadencR Dark with cool-ink graphite surfaces and refined iris-violet actions        | `0.1.0`           |
| CadencR Violet Light | Light      | CadencR Light with soft alabaster-lilac paper and deep royal violet actions         | `0.1.0`           |

These are separately authored plugins, **not built-in or bundled themes**. Their
presence in this monorepo does not install or activate them. They are original
palettes without third-party visual assets, textures or executable content.
Source license: Apache-2.0; see [`LICENSE`](LICENSE).

## Provenance and candidate status

- Graphite, Ember, and Fjord were imported from the separate
  `cadencr-plugin-themes` source repository at commit `d2067f1`, preserving
  those three `theme.json` files and the license byte-for-byte.
- The eight `cadencr-{mono,cobalt,amber,violet}-{dark,light}` themes are
  monorepo-authored color variants derived from the built-in `cadencr-dark` and
  `cadencr-light` palettes with matching rail/segmented chrome.
- This README and the supplemental Python scripts were modified for monorepo
  paths and commands. The separate source repository remains untouched.
- Proposed initial version: `0.1.0` for each theme. The source review recorded a
  signed source-only baseline (`ba55310`); this import is not a signed release,
  registry acceptance, publication or marketplace activation.
- The source review recorded validation and deterministic packaging using the
  distributed Cadencr `v0.13.0` CLI, plus live current-source API/UI review of all
  three themes and persistence after an isolated restart. Those historical checks
  do not qualify this integration, a packaged Electron build or accessibility
  compliance. No new live-app QA is implied by importing these files.
- Compatibility metadata and registry publication remain pending. Marketplace
  activation is a separate future release decision.

## Source and distribution

```text
plugins/themes/
├── graphite/theme.json
├── ember/theme.json
├── fjord/theme.json
├── cadencr-mono-dark/theme.json
├── cadencr-mono-light/theme.json
├── cadencr-cobalt-dark/theme.json
├── cadencr-cobalt-light/theme.json
├── cadencr-amber-dark/theme.json
├── cadencr-amber-light/theme.json
├── cadencr-violet-dark/theme.json
├── cadencr-violet-light/theme.json
├── scripts/
├── README.md
└── LICENSE
```

Each distribution archive must contain **only `theme.json`**. Keep documentation,
license, previews, package/submission metadata and Git data outside distribution
staging. Never place credentials or private signing keys in this source tree.

## Validate and package

Run from the monorepo root with a reviewed Cadencr CLI. Building and running the
monorepo CLI uses the documented `pnpm rust --` wrapper, never bare `cargo`.
Canonical CLI validation/packaging is separate from the supplemental Python gate.
These commands do not publish or sign anything:

```sh
cadencr plugin validate plugins/themes/graphite --kind theme
cadencr plugin validate plugins/themes/ember --kind theme
cadencr plugin validate plugins/themes/fjord --kind theme

work=$(mktemp -d)
cadencr registry pack-theme --directory plugins/themes/graphite --output "$work/graphite-0.1.0.tar.gz"
cadencr registry pack-theme --directory plugins/themes/ember --output "$work/ember-0.1.0.tar.gz"
cadencr registry pack-theme --directory plugins/themes/fjord --output "$work/fjord-0.1.0.tar.gz"
```

Archive outputs must be new: the CLI refuses overwrites. Review exact bytes and
immutable source provenance before preparing registry submissions. The configured CI job independently fetches the pinned released CLI for canonical
theme checks; this describes the configuration, not a completed hosted run.
Passing CI is not a signed release.

## Recorded deterministic archive hashes

| Candidate            | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------ |
| Graphite             | `feb4ba028cbb4abf9014284322d7920ad647e7c26318db586c8a50d9326ceb17` |
| Ember                | `1cdc169f0c6b037d6117496c9a7c14423b7a3a12147430c124f7ac09f174c05e` |
| Fjord                | `7b9b7cff609f794dc73234e91ddc683ef97b2448718fa413bf4b8b3c9e8f727a` |
| CadencR Mono Dark    | `87f3600a9672fa6f83045e7767852ccb5608810b6fd94f010e2fda510073ed8e` |
| CadencR Mono Light   | `024ea7bbc70b16a3d65e50f11de7ae9f6305b114d7398e9a1f466ea068d5554f` |
| CadencR Cobalt Dark  | `2f3e8300f13e7bd92aa4fa1cd5688aabbae83d5c4c88b914eca929fda6aaa899` |
| CadencR Cobalt Light | `67f6080ee23f96bd4fe45ceba42e3e00dbc36f25242b30c8940ebd99d1634dc1` |
| CadencR Amber Dark   | `de60fac36c49e86772b4d487c0c4c5c9a9d536794e1af0648536b2e4e19513c3` |
| CadencR Amber Light  | `3ab4116bfafbe90c9d2aacce3c2cec634b7e328f9bad04d86bf05aa0f7087a1a` |
| CadencR Violet Dark  | `6d2b4b88b9144b8e78ecbc17ab28ffc34c41e2c9ca906e8939c3cc1a7fe369b1` |
| CadencR Violet Light | `bd2b488b00323626b99b9f6655043d5c320248189464cea1226f6db479c07352` |

These source-review hashes identify inert candidate archives, not public
availability or signed registry acceptance. Revalidate after any source change.

## Supplemental visual-state gate

Requires Python 3 only; no packages or private host paths. Run from the monorepo
root:

```sh
pnpm test:plugin:themes

# Equivalent direct checks without bytecode output:
PYTHONDONTWRITEBYTECODE=1 python3 plugins/themes/scripts/check_contrast.py
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s plugins/themes/scripts -p 'test_*.py'
```

Each theme receives 40 checks: 18 shared-contract tier pairs (8 at 4.5:1, 9 at
3:1, 1 at 1.5:1), 18 terminal-toolbar/warning/editor/bash state pairs at 4.5:1,
and 4 xterm text/selection/cursor pairs at 4.5:1. Ratios use unrounded sRGB
relative luminance. Dark themes and Fjord keep dark terminal backgrounds
(relative luminance below 0.03), while the light CadencR color variants match
CadencR Light with bright terminal backgrounds (relative luminance at least 0.7).

This narrow gate accepts asset-free, opaque six-digit hex originals only, plus
structural `chrome` (`chassis` / `tabs`) when declared on the CadencR variants.
It rejects extra theme-folder files, symlinks, executable file bits, unexpected
document sections, textures/assets, duplicate JSON keys, missing checked colors
and nonfinite numbers. Mutation/reference tests cover every contrast pair and
unsafe inputs; a separate source-facts test checks retained license/theme
digests and all package-template identities. The tier snapshot was reviewed
against Cadencr `v0.13.0` and needs review when the shared contract changes.

This is **not** the complete theme schema, a general asset validator, a WCAG audit
or packaging/signing logic. The reviewed CLI is authoritative for canonical
validation and packaging. Passing this gate does not certify rendered
hover/focus/disabled states: live visual review remains a separate prerequisite
before publication.

## Source review and package inputs

[`readiness.json`](readiness.json) records the retained license digest, all
eleven exact `theme.json` digests and deterministic canonical archive digests.
The default Python tests verify current source bytes and source-owned package
identities. These themes contain declarative opaque color values (and optional
structural `chrome.chassis` / `chrome.tabs` on the CadencR variants) only: no
artwork files, fonts, textures, external assets, scripts or runtime dependencies
are present.
The source import records describe original palettes under Apache-2.0; retained
license/source facts are not a legal attestation of authorship or human approval.

The discriminated templates in [`package-templates`](package-templates/) fix the
known `theme` kind, identity/version, descriptions, source repository, license and
`document_version: 1`. The publisher is the official `cadencr` publisher and the
first compatible desktop is `0.15.0` (release-owner decisions, 2026-10-25). The public
archive URL and digest remain explicit `PENDING` placeholders rather than invented
values; release preparation derives immutable source-tag-bound archive URLs from
approved policy, and publication itself stays closed.

Templates, readiness data, README and LICENSE remain outside the distribution
folders. Each archive must still contain only `theme.json`; the root license is
source/release documentation, not an extra theme payload member. Historical UI
review and the 40-pair contrast gate remain useful scoped evidence, not an
accessibility certification or a new packaged-app review. Publication stays closed.
