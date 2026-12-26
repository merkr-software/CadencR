# Multi-export plugins

A **plugin** is one marketplace package that contributes several kinds at
once — for example a theme, a provider (agent CLI connector) and a custom tab,
in any combination. It is released, signed, listed and updated as one unit,
while each member keeps its own installer, receipts, switch and revocation. Its
tabs and pages share one set of [permissions](#permissions).

Normative code: `packages/registry-core/src/plugin_package.rs` (contract and
flattening), `marketplace_plan.rs` (mirroring), `submission/schema_two.rs`
(source binding). Author workflow: `tooling/marketplace-registry/AUTHORING.md`
("Multi-export plugins").

## Catalog entry

A schema-2 catalog entry of kind `plugin`:

```json
{
  "kind": "plugin",
  "package": {
    "plugin": {
      "id": "aurora",
      "name": "Aurora",
      "description": "Theme, agent and dashboard tab",
      "version": "1.0.0",
      "repository": "https://github.com/acme/aurora",
      "license": "MIT"
    },
    "host": {
      "publisher": "acme",
      "compatibility": { "min_app_version": "0.16.0" }
    },
    "contributes": [
      {
        "kind": "provider",
        "package": {
          "agent": { "id": "aurora-agent", "…": "…" },
          "host": { "…": "…" }
        }
      },
      {
        "kind": "tab",
        "package": {
          "tab": { "id": "aurora-tab", "…": "…" },
          "host": { "…": "…" }
        }
      },
      {
        "kind": "theme",
        "package": {
          "theme": { "id": "aurora-theme", "…": "…" },
          "host": { "…": "…" }
        }
      }
    ]
  }
}
```

- A member's `kind` is `provider`, `theme`, `tab` or `page`; a page's body is a
  tab's, under `package.tab`.
- `contributes` holds 1–6 **complete standalone entries**, validated by their
  own kind's rules, sorted by kind then id. Plugins never nest.
- Every member carries the plugin's `version`, `repository`, `host.publisher`
  and `host.compatibility`: one release ships and updates them together.
- The plugin id and every member id share the catalog's single id namespace
  (`id@version` uniqueness, normalized-id collisions, immutable ownership), so a
  member id can never be reused by another package or kind.
- The plugin's `host` holds only `publisher` and `compatibility`: a plugin has
  no archive of its own, so it declares no assets. Members keep theirs (a
  provider member still declares its icon, readme and license).

## Consumption

Apps never install "a plugin": `cadencr_registry_core::catalog_members`
flattens a catalog into the single-kind entries each installer already
resolves. The service uses it for theme and tab resolution, recommendations,
tab review (platform, protocol, blocklist) and receipt retention, and for the
provider view. Installing a plugin is installing each member through its
existing endpoint, which the desktop orchestrates. Revocation stays per member
on the theme, tab and provider blocklists. Blocking a plugin means listing each
member.

**Forward compatibility.** Since `0.16.0` the Rust service's consumed-catalog
rules (`Rules::Consume`) skip an entry, or a plugin member, of a kind the build
does not know, instead of rejecting the whole catalog. Publication
(`Rules::Publish`) still refuses it. The desktop is not as tolerant: released
desktops up to `0.16.4` fail their whole Marketplace page on one entry of an
unknown kind. A new kind is therefore never signed into a channel those
releases read (`marketplace-v2`, `marketplace-v2-admin`); it ships on a new
channel only builds that handle it read, as listing media does on
`marketplace-v2-media` (see
[Marketplace release configuration](./MARKETPLACE_RELEASE_CONFIG.md#listing-media-rollout)).

## Permissions

The user allows the plugin, not each of its tabs and pages: once one of them may
see the projects, all of them may. The accesses compared, and where they are
kept, are in [CUSTOM_TABS.md](./CUSTOM_TABS.md) §3 and §4.1. What follows from it:

- A tab or page is asked about only for what its plugin is not allowed yet. The
  consent dialog lists all it asks for and marks what is new.
- A native backend is a program, not a permission: each one is allowed for its
  own part, and again when its binary changes. A secret is allowed for the part
  it is entered in.
- Being allowed turns nothing on. Installing a plugin turns its pages on, which
  belong to the whole workspace, once they are allowed: the dialog opens by
  itself for what is missing, and declining leaves them installed and off. A tab
  waits for the user, who may want it in some projects only.
- A program allowed for a page is not allowed for a tab, which runs it in the
  user's project.
- An update that asks a part for more than the plugin is allowed waits for
  review. Accepting it for one part also installs the updates of the others that
  ask for nothing more.
- A plugin installed again after all its parts were removed shares nothing from
  before. What the user accepted for one part still holds for that part, as for a
  tab published on its own.
- Themes, providers and language servers ask for no permission.

The service reads a part's plugin from the signed catalog kept in its receipt,
or from the `plugin.json` it is built under. A part published on its own has no
plugin and keeps a consent of its own.

## Publication

A plugin is one schema-2 submission. Every member archive (theme and tab web
archives, tab backend archives, provider binaries) must be an asset of the
submission's source release tag. The registry mirrors it into **one** release,
`plugin-<id>-v<version>`, with member-prefixed targets and assets:

| Member target     | Plan target                   | Mirrored asset                             |
| ----------------- | ----------------------------- | ------------------------------------------ |
| theme web archive | `theme:<id>:theme`            | `theme-<id>-theme.tar.gz`                  |
| tab web archive   | `tab:<id>:tab`                | `tab-<id>-tab.tar.gz`                      |
| tab backend       | `tab:<id>:backend-<platform>` | `tab-<id>-backend-<platform>-<sha>.tar.gz` |
| provider binary   | `provider:<id>:<platform>`    | `provider-<id>-<platform>-<sha><suffix>`   |

The publisher verifies each staged and public archive with its member kind's
rules. A plugin plan may carry up to `6 × 6` targets.

## Local authoring

**Settings → Plugins → Create plugin** creates a plugin on this machine and runs
its parts from their folders while they are built
(`packages/service/src/domain/plugin_bundles/`, where a plugin under
construction is called a _bundle_). It asks what the plugin contains: a tab or a
page alone keeps the folder of a [custom tab](./CUSTOM_TABS.md#8-authoring);
anything else, a single provider or theme included, is a bundle. A folder copied there by hand is listed the
same way.

```text
<data>/plugins/bundles/<id>/     # one Git repository, project and conversation
  plugin.json                    # the author manifest `cadencr plugin validate` reads
  <id>-tab/                      # the scaffold of a tab (docs/CUSTOM_TABS.md §8)
  <id>-page/
  <id>-agent/                    # the scaffold of a provider, `<id>-agent.json` included
  <id>-theme/                    # a copy of the theme in use at creation
```

The project has `authoring_target = 'plugin'`. The parts run
from there: the tab and theme registries read them in place, next to the
standalone ones, and an id used by a standalone folder wins over the part. A
provider's descriptor is the exception: this machine keeps a copy in its
`providers/` that runs the part's build, written when it is registered and
brought up to date with the part at each start. The copy keeps what belongs to
this machine: whether the provider is on, and the environment variables that the
part leaves out or empty, which is how a part asks for a key nobody commits.
Everything else follows the part, so change it there; a variable removed from
the part has to be removed from the copy as well.
Each part keeps the rules of its kind, so each keeps its own switch and removal
rules; what differs is that a part cannot be deleted alone, and that tabs and
pages share the plugin's [permissions](#permissions).

| Part            | While it is built                                                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tab, page       | Reloaded after each build. Consented and turned on at creation; a manifest that asks for more than the plugin is allowed waits for the user.               |
| Theme           | Listed with the user's themes, repainted on save.                                                                                                          |
| Provider        | Runs `bin/provider`. Registered on this machine at creation, or from its button for a part added later; a build or an edited descriptor takes effect at the next start of Cadencr. |
| Language server | Listed only: Cadencr runs one once its plugin is installed.                                                                                                |

| Endpoint                                                | Purpose                                                                                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/plugin-bundles`                               | Every plugin being built, the problems of its `plugin.json`, and the state of each part: `ready`, `off`, `needs_approval`, `not_built`, `invalid`, `not_registered`, `restart_required` or `not_supported_locally`. |
| `POST /api/plugin-bundles`                              | Create one: `{name, description?, tab, page, provider, theme?}`, at least one part. 409 `PLUGIN_BUNDLE_SETUP_FAILED` when the folder exists but its setup did not finish.                                           |
| `POST /api/plugin-bundles/{id}/workspace`               | Its project and conversation, created if missing. Also finishes a setup that stopped.                                                                                                                               |
| `POST /api/plugin-bundles/{id}/providers/{provider_id}` | Register a provider part on this machine.                                                                                                                                                                           |

Creating a plugin and registering a provider are on the loopback listener only:
both can make this machine run a program as an agent. A change to `plugin.json`,
to a provider's build or to its descriptor is announced as `app/plugin_tab_changed` with the
plugin's id.

## Rollout and open items

- **Registry cutover.** The registry workflows run a pinned released `cadencr`
  CLI, which refuses `kind: plugin` until a CLI built from this change is
  released, qualified and pinned (`docs/MARKETPLACE_RELEASE_CONFIG.md`). Only
  after that can a plugin be submitted.
- **Official plugins.** `scripts/official-plugin-prepare.py`,
  `official_plugin_pack.py` and the tag globs know the three single kinds only.
  An official multi-kind plugin needs them extended.
- **Packing from the app.** Project settings check a plugin built here, but do
  not pack or release it: each part is packed with the `cadencr` command line.
- **Atomicity.** A plugin install is a sequence of member installs. A failure
  leaves earlier members installed and reports the failing member. Retrying is
  idempotent.
