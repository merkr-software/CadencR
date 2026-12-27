# Official CadencR plugin sources

These plugins share the CadencR repository, **not its application build**. They
are not bundled desktop resources or automatically installed plugins. The desktop
uses the same provider-neutral installation, trust and conformance rules for
first-party and third-party packages.

## Plugins

| Plugin                                                                                  | Source                                                     | Source version                        | Minimum app |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------- | ----------- |
| Cursor provider                                                                         | [`providers/cursor`](providers/cursor/README.md)           | `0.1.5`                               | `0.18.0`    |
| Google Antigravity provider                                                             | [`providers/antigravity`](providers/antigravity/README.md) | `0.1.4`                               | `0.16.4`    |
| Official themes (Graphite, Ember, Fjord, CadencR Mono/Cobalt/Amber/Violet Dark & Light) | [`themes`](themes/README.md)                               | `0.1.1` each                          | `0.15.0`    |
| Page: GitHub                                                                            | [`pages`](pages/README.md)                                 | `0.1.0`                               | `0.18.0`    |
| 25 language servers                                                                     | [`lsp`](lsp/README.md)                                     | `0.1.1` (TypeScript, tsgo) or `0.1.0` | `0.16.1`    |

These are the versions in this checkout. The marketplace catalog says what is
published.

Pi is maintained outside this repository as
[edjubert's independent connector](https://github.com/edjubert/cadencr-plugin-provider-pi).
The registry handoff of `pi` follows the [ownership handoff contract](../docs/PI_PROVIDER_HANDOFF.md).

## Separate commands

Run from the repository root after `pnpm install --frozen-lockfile`:

```sh
pnpm run test:plugins
pnpm run check:plugin:pages
pnpm run test:plugin:pages
pnpm run build:plugin:pages
pnpm run update:plugin:pages
pnpm run check:plugin:cursor
pnpm run test:plugin:cursor
pnpm run build:plugin:cursor
pnpm run package:plugin:cursor --directory /absolute/new/cursor-payload
pnpm run check:plugin:antigravity
pnpm run test:plugin:antigravity
pnpm run build:plugin:antigravity
pnpm run package:plugin:antigravity --directory /absolute/new/antigravity-payload
```

The Cursor and Antigravity connectors are Cargo workspace members with separate
plugin task names. Workspace Rust checks cover both. Generic Turbo application
tasks do not execute these plugins. No application workspace dependency may
reference them. Generated `bin/` and `dist/` output is ignored. A page's release packs
the `dist/` CI builds ([Built payloads](RELEASING.md#built-payloads)), and
`check:plugin:pages` fails when a build differs from the digests the policy reviews.

CI has a separate unprivileged `plugins` job included in the required checks. It
checks supplemental theme contrasts, then downloads the checksum-pinned released
CLI for canonical theme validation and deterministic packaging. The
[native provider workflow](../.github/workflows/cursor-provider-build.yml)
qualifies and packages the exact provider executables on macOS and Linux.

## Independent releases

Plugin tags use an explicit namespace, for example:

```text
plugins/provider-cursor/v0.1.5
plugins/theme-graphite/v0.1.1
plugins/page-github-issues/v0.1.0
lsp-typescript-language-server-v0.1.1
```

Plugin versions are independent of the app version. Each immutable artifact binds
its actual source commit/tag. Namespaced tags must be URL-encoded in release-asset
metadata by the shared registry tooling. Desktop releases match `v*` tags.

See [`RELEASING.md`](RELEASING.md) for source/tag binding, sanitized artifact output
and protected publication. The registry remains a separate repository; source
changes here do not publish a signed catalog or transfer registry ownership.

A release can also publish the listing's icon and gallery from
`media/<kind>-<id>/`, once its policy entry (or, for Cursor and Antigravity, its
native `MEDIA` entry) reviews them. See [Listing media](RELEASING.md#listing-media).

## Source/package readiness

| Source             | Machine-readable facts                                                                                                                      | Source-owned package inputs                                                                                                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cursor             | [`readiness.json`](providers/cursor/readiness.json): source/license digests, external runtime and native qualification state                | [`package-template.json`](providers/cursor/package-template.json): provider `cursor`, publisher `cadencr`, minimum app `0.18.0`; archive `PENDING`. Released through the [native path](RELEASING.md#compiled-providers). |
| Google Antigravity | [`readiness.json`](providers/antigravity/readiness.json) records source and license digests, the external runtime, and qualification state. | [`package-template.json`](providers/antigravity/package-template.json) declares provider `antigravity`, publisher `cadencr`, minimum app `0.16.4`, and pending archives.                                                 |
| Themes             | [`readiness.json`](themes/readiness.json): exact source/license/archive digests and visual evidence boundary                                | [`package-templates`](themes/package-templates/): eleven identities, document version, publisher `cadencr`, minimum app `0.15.0`                                                                                         |
| Pages              | `release-policy.json`: digests of the compiled files                                                                                        | [`package-templates`](pages/package-templates/): `github-issues`, publisher `cadencr`, minimum app `0.18.0`                                                                                                              |
| Language servers   | `release-policy.json`: digests of the built archives                                                                                        | One `package-template.json` per server in [`lsp`](lsp/): publisher `cadencr`, minimum app `0.16.1`                                                                                                                       |

The canonical CLI owns schema/archive validation. Trusted release jobs consume
reviewed Git data and never execute candidate build scripts.
