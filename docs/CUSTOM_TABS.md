# Custom tabs

A custom tab is a plugin whose web UI Cadencr shows as a feature-page tab, next
to Agent, Terminal, Git, Editor and Browser. A custom page is the same plugin
with an entry in the sidebar (§11). A user builds one in an authoring project
(`authoring_target = 'tab'`) or installs one from the
[marketplace](./MARKETPLACE_V1.md). The reasons behind the design are in
[PLUGIN_STRATEGY.md §4](./PLUGIN_STRATEGY.md#4-custom-tabs-and-pages).

This document is the contract shared by the service, the Electron host, the
renderer broker, `@cadencr/tab-sdk` and `@cadencr/tab-kit`. Change it first,
then the code.

A tab is one of three **levels** (§6.2), from least to most reach: a page
that only reads Cadencr data (**read-only**), a page that also asks Cadencr to
run the programs it lists (**runs commands**, §4.6), and a page with its own
native process that runs with the user's rights (**native code**, §4.7).
Cadencr does not sandbox native code; what it always
enforces is the tab's access to Cadencr itself. A listed command runs with
arguments the tab chooses, and most programs can run arbitrary code from their
arguments, so **runs commands is trusted like native code**: both need the
same explicit trust at consent (§6.2).

## 1. Model

| Term             | Meaning                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Custom tab**   | A plugin of kind `tab`: a folder holding `tab.json` and a static `dist/` bundle.                                                                              |
| **Custom page**  | The same kind of plugin, contributing a page of the sidebar instead of a tab of a conversation (§11).                                                               |
| **Tab instance** | One live rendering of a custom tab inside one feature page. Identified by an opaque `instanceId`.                                                                   |
| **Grant**        | An ephemeral, in-memory, opaque token the service mints for one instance. It names the plugin, project, feature and the consented scopes. Never shown to the guest. |
| **Guest**        | The plugin's web page, running in an isolated `WebContentsView`.                                                                                                    |
| **Broker**       | First-party renderer code that owns the guest's `MessagePort`, holds the grant, and relays requests.                                                                |

Invariants:

1. No third-party JavaScript ever runs in the Cadencr renderer. Guests run in
   their own process, partition and origin.
2. The guest has no network (`connect-src 'none'`). Every byte it gets comes
   through its `MessagePort`.
3. Authorization is enforced by the **service** from the grant. Context the host
   hands the guest is information, not authority.
4. Deny by default: an API route is reachable by a plugin only when the policy
   table lists it.
5. Desktop only. The remote/mobile SPA shows a placeholder.

## 2. Package layout on disk

```
~/.cadencr/plugins/tabs/<id>/      # a Git repository (authoring project)
  tab.json                         # manifest (§3)
  icon.svg                         # optional, ≤ 32 KiB
  package.json, src/, vite.config.ts, …
  dist/                            # build output Cadencr loads (gitignored)
    index.html                     # `entry`
```

The root is `settings_store::dir::sibling_dir("plugins").join("tabs")`, the
sibling of `plugins/themes`. Cadencr rescans it on startup and watches it
(`tab.json`, `icon.svg`, `dist/**`). A tab or page can also be one part of a
plugin of several parts, in `plugins/bundles/<plugin id>/`: same layout, same
rules (see [MULTI_EXPORT_PLUGINS.md](./MULTI_EXPORT_PLUGINS.md#local-authoring)).

## 3. Manifest — `tab.json`

```json
{
  "schema_version": 1,
  "kind": "tab",
  "id": "changed-files-graph",
  "name": "Changed files graph",
  "version": "0.1.0",
  "description": "Graph of the files this feature changed.",
  "icon": "icon.svg",
  "api_version": 1,
  "entry": "dist/index.html",
  "tab": { "label": "Graph", "replaces": ["git"] },
  "permissions": ["features:read", "git:read"],
  "network": {
    "allowed_origins": ["https://gitlab.example.com"],
    "reasoning": "Reads merge-request pipelines from the team GitLab."
  },
  "configuration": [
    { "key": "gitlab_url", "type": "string", "label": "GitLab URL", "scope": "global" },
    { "key": "gitlab_token", "type": "secret", "label": "Access token", "scope": "global" },
    {
      "key": "group",
      "type": "select",
      "label": "Grouping",
      "scope": "project",
      "options": ["directory", "extension"],
      "default": "directory"
    }
  ],
  "commands": [{ "program": "git", "reasoning": "Reads who changed these files." }],
  "backend": {
    "protocol": 1,
    "binary": {
      "darwin-aarch64": "bin/darwin-aarch64/ports",
      "darwin-x86_64": "bin/darwin-x86_64/ports",
      "linux-x86_64": "bin/linux-x86_64/ports"
    },
    "reasoning": "Lists the processes listening on local ports."
  },
  "shortcuts": [{ "id": "refresh", "keys": ["mod", "r"], "description": "Refresh the graph" }]
}
```

`commands`, `backend`, `shortcuts` and `tab.replaces` are optional; most tabs
declare none.

Rules (validated by `cadencr-plugin-core::tab`, the service and
`cadencr plugin validate --kind tab`):

- `id`: `^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$` and equal to the folder name.
  It is a URL host label (`cadencr-tab://<id>/`).
- `name` 1–64 chars, `version` semver, `description` ≤ 280 chars, `tab.label`
  1–24 chars (defaults to `name`).
- `tab.replaces`: built-in tabs the user may show this tab in place of (§10),
  unique values among `terminal`, `git`, `editor` and `preview`
  (`REPLACES_INVALID`, `REPLACES_DUPLICATE`). Agent, Home and Browser cannot
  be replaced: the first is the agent's own surface, the second leads to the
  other tabs, and the agent's browser tools need the third. A declaration, not
  a permission: it leaves the hash unchanged.
- `api_version`: integer; v1 hosts accept `1`.
- `schema_version`: `1` or `2`. New scaffolds use `2`; existing v1 manifests
  keep working. `contributes.editor` requires v2 and a native `backend`;
  `contributes.page` requires v2 and excludes `tab` (§11).
- `entry`, `icon`: relative, normalized, no `..`, no absolute paths, no
  backslashes; `icon` must end in `.svg`.
- `permissions`: unique values from the scope list in §6. Unknown scopes are
  errors.
- `network.allowed_origins`: `https://host[:port]` origins (`http://` allowed
  only for `localhost`/`127.0.0.1`), no paths, no wildcards, ≤ 16 entries.
  `reasoning` is required when the list is non-empty or a field has type
  `origin`.
- `configuration`: ≤ 32 fields; `key` `^[a-z][a-z0-9_]{0,47}$`, unique; `type`
  ∈ `string | number | boolean | select | secret | origin`; `scope` ∈ `global | project`;
  `select` requires non-empty `options`, none blank or repeated; `secret`
  and `origin` cannot have a `default`. A `secret` may name the one `origin` it
  is sent to (§11.4; `CONFIG_ORIGIN_INVALID`).
- `commands`: ≤ 16 entries; `program` is a bare file name
  (`^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$`, no path, no arguments), unique
  case-insensitively, resolved on the user's `PATH` at run time; `reasoning`
  1–280 chars, required. General-purpose launchers are refused
  (`COMMAND_NOT_ALLOWED`): shells and script hosts (`sh`, `bash`, `zsh`,
  `pwsh`, `cmd`, `wscript`, `mshta`…),
  interpreters and runtimes (`node`, `python`, `ruby`, `perl`, `deno`, `bun`,
  `java`, `dotnet`…), package runners (`npx`, `npm`, `pnpm`, `yarn`, `uvx`,
  `pipx`…) and launchers/privilege tools (`env`, `sudo`, `xargs`, `nohup`,
  `open`, `start`…), with or without a Windows suffix or a version suffix
  (`python3.12`, `node18`, `php-8.2`; `cadencr_plugin_core::tab::DENIED_PROGRAMS`). Listing a program names
  _which_ program runs, not what it does with its arguments. This list is
  **not a sandbox**: everyday programs run arbitrary code from their arguments
  (`git -c alias.x='!sh …' x`, `find -exec`, `awk 'BEGIN{system(…)}'`),
  `ssh -o ProxyCommand`, `tar --to-command`, `rsync -e`, `make -f`), so a tab
  that lists any command is consented to as code running with the user's
  rights (§6.2). It only keeps a manifest from hiding "runs anything" behind
  an honest-looking list.
  - `allowed_args` (optional): the beginnings a request's arguments may have,
    word for word, such as `[["ec2", "describe-instances"], ["ssm", "start-session"]]`.
    Absent, any arguments are accepted. 1–64 distinct beginnings of 1–16 words,
    each ≤ 256 characters without control characters (`COMMAND_ARGS_INVALID`).
    What follows an accepted beginning is the plugin's choice, so this narrows
    a program that has subcommands; it does not make one with powerful options
    (`ssh`, `git`) safe.
  - `long_running` (optional, pages only; `COMMAND_LONG_RUNNING_UNAVAILABLE` on
    a tab): `exec.start` may leave the program running (§11.5).
- `backend.protocol`: the stdio protocol version, `1` or `2`
  (`BACKEND_PROTOCOL_UNSUPPORTED` otherwise). `backend.binary`: at least one
  entry (`BACKEND_BINARY_REQUIRED`) mapping a platform — `darwin-aarch64`,
  `darwin-x86_64` or `linux-x86_64`; anything else, Windows included, is
  `BACKEND_PLATFORM_UNKNOWN` — to a clean relative path inside the tab folder
  (`PATH_INVALID`). `reasoning` 1–280 chars, required. Only the map's shape is
  validated: this platform's binary missing or not a native executable is a
  warning (`BACKEND_UNAVAILABLE`), like an unbuilt entry, and other platforms'
  binaries are only reported by `cadencr plugin validate`, which also runs
  this platform's built binary through the protocol conformance checks
  (§4.7). A platform with no
  entry cannot run the backend (the summary's `backend_availability` is
  `unavailable_on_platform`). The former `command`/`args` launch line is
  refused with `BACKEND_COMMAND_REMOVED` and how to migrate.
- `shortcuts`: ≤ 16 entries (`SHORTCUTS_TOO_MANY`), each fired only while the
  tab has focus (§5.1). `id` `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`, unique
  (`SHORTCUT_ID_INVALID`, `SHORTCUT_ID_DUPLICATE`); `description` 1–80 chars
  (`SHORTCUT_DESCRIPTION_INVALID`); `keys` in the desktop's shortcut tokens:
  modifiers `mod` (⌘ on macOS, Ctrl elsewhere), `ctrl`, `alt`, `shift`, each
  at most once, plus exactly one key — a lowercase letter, a digit, `f1`–`f12`,
  `enter`, `escape`, `space`, `up`, `down`, `left`, `right`, `plus`, `minus`,
  `comma`, `slash`, `backtick`, `backspace`, `lbracket` or `rbracket` — with
  `mod`, `ctrl` or `alt` held, since a bare or Shift-only key is typing
  (`SHORTCUT_KEYS_INVALID`); no two on the same keys
  (`SHORTCUT_KEYS_DUPLICATE`). Colliding with a Cadencr shortcut is not a
  validation error, as Cadencr's are rebindable: the host disables that one
  (§5.1). Shortcuts are not permissions, so they leave the hash unchanged.
- Unknown top-level keys are errors: the format is closed.

**Permissions hash**: SHA-256 (hex) over the canonical JSON
`{"permissions":[sorted],"allowed_origins":[sorted]}`, extended with
`"commands":[sorted programs],"trust":1` when `commands` is non-empty and
`"backend":{"protocol":1,"binary":{<platform>:<path>, sorted by platform}}`
when a backend is declared (each key omitted otherwise, so a tab declaring
neither keeps its hash). A command with `allowed_args` or `long_running` adds
`"command_access"`, those commands sorted by program with their sorted
beginnings and lifetime. Consent is recorded against this hash; a widened
manifest — a new scope, origin, program, backend, or a platform's binary
added or moved — requires a new consent. Reasons, labels and
versions do not. `"trust":1` marks consent to commands given with the
explicit code-trust acknowledgment (§6.2): consents to commands recorded
before it was required no longer match and are asked for again. An editor
contribution adds
`"editor":{"label":<label>,"open_method":<method>}` after `backend` in the
canonical JSON, so adding or changing that contribution changes the hash.
A page adds `"page":{"label":<label>}`, and `origin` fields add
`"user_origins":[sorted keys]`. A `secret` bound to an origin adds
`"secret_origins":{<secret key>:<origin or field key>, sorted by key}`: binding it
elsewhere, or to nothing, requires a new consent.
When no editor is declared, even with an empty `contributes` object or a v2
manifest, the old hash is unchanged.

**Access of a plugin.** A tab or page that is one part of a plugin
([MULTI_EXPORT_PLUGINS.md](./MULTI_EXPORT_PLUGINS.md#permissions)) is allowed for
the whole plugin. Consent to it also records, for the plugin, each access the
part asks for, as canonical JSON (`AccessItem::key`,
`packages/plugin-core/src/tab/access.rs`):

| Access                                    | Key                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| Its own view, storage and settings        | `"run"`                                                                         |
| A scope                                   | `{"permission":<scope>}`                                                        |
| A site                                    | `{"origin":<origin>}`                                                           |
| The site the user enters in a setting     | `{"user_origin":<field key>}`                                                   |
| A secret, and where it may be sent        | `{"secret":{"part":<tab id>,"key":<field key>,"origin":<origin or field key>}}` |
| A program, where it runs, and its reach   | `{"command":{"program":<program>,"runs_in":<place>,"access":<command_access>}}` |
| The part's native backend                 | `{"backend":{"part":<tab id>,"program":<as in the hash>}}`                      |

A part whose every access is already there needs no consent of its own, whatever
its hash. Accesses are compared by key:

- A secret bound to no origin is one access per site its part may reach, so a
  site added later is asked about even when another part already reaches it.
- The same program with other arguments, or another lifetime, is another access.
  So is a page's program run by a tab: `runs_in` is `conversation` for a tab,
  whose programs run in its conversation's folder, the user's code, and `page`
  for a page, whose programs run in the page's own.
- A secret is entered for one part, and a backend is that part's program: their
  keys name it, and no part's consent covers another's.
- What a part contributes, its page or its editor, is no access.

A part still gets only the scopes its own manifest declares.

### 3.1 Editor contribution

```json
{
  "schema_version": 2,
  "contributes": {
    "editor": { "label": "Example editor", "open_method": "editor.open" }
  }
}
```

This fragment extends the ordinary tab manifest. `label` is 1–24 characters;
`open_method` is a plugin-defined method of 1–128 ASCII letters, digits or
`._:-`. The host passes `EditorOpenFileParams { path, line?, column? }` with
1-based positions. The native backend must acknowledge the navigation before
the editor controller focuses the surface. An editor contribution appears as
`editor` in the installed tab's API summary and staged update.

Tabs and editors share the Electron surface host, isolation, theme, shortcut
relay, port bootstrap, overlay suppression and hidden-guest recycling. Their
instance identities are distinct: `<feature>:plugin:<id>` for a tab and
`<feature>:editor:<id>` for an editor. A surface cannot change kind in place.
Backend presence follows the logical surface, independent of guest visibility
and recycling. Tab and editor leases can coexist for the same backend; closing
one does not stop a backend still leased by the other.

The host primitive is `PluginEditorSurface`, mounted once per conversation
outside CodeMirror's split tree. Web/mobile clients show CodeMirror with a
visible explanation instead of creating native surfaces.

#### Editor selection and navigation

Settings → Editor stores `editor_backend` in the existing workspace settings:

| Value         | Editor                                         |
| ------------- | ---------------------------------------------- |
| `codemirror`  | Built-in CodeMirror                            |
| `neovim`      | Built-in Neovim during the coexistence release |
| `plugin:<id>` | The installed plugin's `contributes.editor`    |

An absent key preserves `editor_vim_mode_level`: `2` selects built-in Neovim;
other levels select CodeMirror. Vim motions are a separate control. Changing
them first records the legacy editor identity if necessary, and neither
setting's new value enters the cache before the service confirms its write.

File tree actions, file/content search, the command palette, conversation and
diff links, LSP navigation and theme editing use `useOpenEditorFile` or
`useEditorFileNavigator`. Preview remains a separate document action. Common
line and column values are 1-based, including the CodeMirror fallback.

The controller reveals the Editor, waits up to 15 seconds for the connected
surface, calls its declared method through the broker's existing scoped grant,
then focuses after acknowledgement. Ordering is per conversation and begins
before asynchronous settings resolution. A response from an older opening,
an obsolete editor choice or a recycled surface cannot regain focus.

Missing, disabled, blocked, unsupported or unbuilt editors produce an
explanation above CodeMirror. A transport/backend failure is also reported and
opens that file in CodeMirror. Requests with effects are never automatically
replayed; the user can retry the editor explicitly.

Editor presence persists after leaving its conversation page and releases
when the contribution becomes unavailable, the selected editor changes or
the conversation is deleted. Only conversations that mounted the editor
acquire presence; choosing a plugin does not start it for every conversation.

The shortcut relay reserves the host's fuzzy file search and Explorer toggle
only on editor surfaces, including user remapping and non-QWERTY layouts.
Buffer commands such as save remain the editor plugin's responsibility.

## 4. Service

### 4.1 Tables (one migration)

- `projects.authoring_target` CHECK widens to `('theme','provider','tab','plugin')`
  (table rebuild — see the `migration-safety` skill).
- `plugin_tab_enablements(plugin_id TEXT, project_id INTEGER NULL REFERENCES
  projects(id) ON DELETE CASCADE, enabled INTEGER NOT NULL, updated_at TEXT)`.
  `project_id IS NULL` is the global row. Unique per `(plugin_id)` for global and
  per `(plugin_id, project_id)` for project rows.
- `plugin_tab_consents(plugin_id TEXT PRIMARY KEY, permissions_hash TEXT NOT
  NULL, consented_at TEXT NOT NULL, setup_pending INTEGER NOT NULL)`.
  `setup_pending` is set by the creation's consent (§8) and cleared by the
  first stored enablement choice.
- `plugin_allowed_access(source TEXT, plugin_id TEXT, access TEXT, allowed_at
  TEXT)`, unique per `(source, plugin_id, access)` — what the user allowed a
  plugin of several parts (§3). `source` is `local` for one built here and
  `marketplace` for an installed one: what one of them is allowed is never read
  for the other. Creating a plugin here, or installing one none of whose parts is
  installed, clears what an earlier one of the same id had.
- `plugin_tab_config(plugin_id, project_id NULL, key, value TEXT, is_secret,
  updated_at)` — global and project values; secrets live here too and are
  never returned. `is_secret` is kept with the value, so a manifest that
  re-declares a secret field as a plain one cannot read the saved secret.
- `plugin_tab_storage(plugin_id, project_id INTEGER NOT NULL, key, value TEXT,
  updated_at)` — the plugin's own key/value store, per project.
- `plugin_tab_indicators(feature_id INTEGER REFERENCES features(id) ON DELETE
  CASCADE, plugin_id, indicators, updated_at)` — what the tab shows on its button
  and its conversation's sidebar row (§4.8), a JSON list of 1 to 3, one per
  conversation and plugin.

Effective enablement for a project = project row ?? global row ?? off, **and**
a current consent, **and** a valid manifest. Consent is current when the consent
row's hash equals the current permissions hash, or when the tab is a part of a
plugin that is allowed every access it asks for (§3).

### 4.2 Host API (main token, `x-cadencr-token`)

| Method & path                                             | Purpose                                                                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/plugin-tabs?project_id=`                        | List local tabs with manifest, validation, enablement.                                                                               |
| `GET /api/plugin-tabs/{id}?project_id=`                   | One tab.                                                                                                                             |
| `PUT /api/plugin-tabs/{id}/enablement`                    | `{project_id: number\|null, enabled: boolean\|null}`; `null` clears a project override. Enabling needs consent.                      |
| `PUT /api/plugin-tabs/{id}/consent`                       | `{permissions_hash, trusts_code?}`; must equal the current hash (409 `PLUGIN_TAB_CONSENT_STALE`). `trusts_code: true` is required for a `commands` or `backend` tab (422 `PLUGIN_TAB_TRUST_REQUIRED`). Holds for the other parts of the tab's plugin (§3), and installs their staged updates that ask for nothing more. |
| `GET/PUT /api/plugin-tabs/{id}/configuration?project_id=` | Settings form values; secrets come back as `{ "is_set": true }`.                                                                     |
| `GET /api/plugin-tabs/{id}/assets/{*path}`                | Static bytes from the plugin folder with CSP headers (§5.2). Empty path = `entry`.                                                   |
| `POST /api/plugin-tabs/{id}/grants`                       | `{feature_id}` → `{token, expires_at, scopes, api_version}`. 403 `PLUGIN_TAB_DISABLED` if not effective for the feature's project.   |
| `POST /api/plugin-tabs/authoring`                         | `{name, description?}` → `{plugin_id, project_id, feature_id, dir}`. Creates the authoring project (§8).                             |
| `GET /api/plugin-tabs/{id}/activity?feature_id=`          | What the tab ran in that conversation since launch (a page: without `feature_id`): `{commands: PluginTabExecRecord[] (newest first, ≤ 50), backend: status\|null}`. |
| `GET /api/plugin-tabs/{id}/processes`                     | What a page keeps running and what recently ended (§11.5).                                                                           |
| `DELETE /api/plugin-tabs/{id}/processes/{process_id}`     | Stop one of them; answers once it is gone.                                                                                           |
| `DELETE /api/plugin-tabs/{id}/backends/{feature_id}`      | Stop the tab's backend there and clear its crash history; the tab's next request starts it again.                                    |
| `GET /api/plugin-indicators`                              | Every tab's indicators, with the name of the plugins they come from (§4.8).                                                          |
| `DELETE /api/plugin-tabs/{id}/indicators/{feature_id}`    | The tab was closed there: its indicators go with it (§4.8).                                                                          |

Summary shape (`PluginTabSummary`): `id, name, version, description, label,
icon_svg (string|null), api_version, entry, entry_present, revision, permissions,
network {allowed_origins, user_origins, secret_origins, reasoning}, configuration, permissions_hash, status
("valid"|"invalid"), errors[], warnings[], dir, authoring_project_id|null,
bundle_id|null (the plugin of several parts it is built in),
plugin_id|null (the plugin of several parts it belongs to, built here or
installed), new_access|null (what it waits for the user to allow beyond what that
plugin already is; null before anything was allowed),
enablement {global: bool|null, project: bool|null, effective: bool,
consent_required: bool}, commands[], replaces[], backend|null, backend_availability
("available"|"unavailable_on_platform"|null), access_level
("ui"|"commands"|"backend"; "ui" when the manifest is unreadable)`.

### 4.3 Plugin API (grant token, `x-cadencr-plugin-token`)

`auth_middleware` accepts **either** the main token **or** a plugin token,
never both. With a plugin token it:

1. resolves the grant (unknown/expired → 401 `PLUGIN_TOKEN_INVALID`);
2. looks up `(method, MatchedPath)` in the policy table (missing → 403
   `PLUGIN_SCOPE_DENIED`);
3. checks the entry's scope is granted (403 `PLUGIN_SCOPE_DENIED`);
4. checks the binding: `FeaturePath(param)` / `FeatureQuery(param)` must equal
   the grant's feature, `ProjectPath`/`ProjectQuery` its project, `Unbound`
   requires nothing more (403 `PLUGIN_BINDING_DENIED`);
5. inserts a `PluginPrincipal` request extension.

Bindings read parameters with axum's own decoders (`RawPathParams`, `Query`) —
exactly what the handler will see. Every occurrence of a repeated `feature_id`
/ `project_id` must match, and an undecodable path or query binds nothing.
Plugin-token traffic is rate-limited per plugin (1200 requests/min, its own
bucket). The `self/configuration` and `self/net/fetch` routes re-check the
tab's current permissions hash against the one the grant was consented under;
a mismatch (e.g. a widened `allowed_origins` the watcher has not acted on yet)
revokes the grant on the spot (401 `PLUGIN_TOKEN_INVALID`). Tab ids that equal
a static `/api/plugin-tabs/<segment>` (`authoring`, `grants`, `self`, `ws`) are
reserved.

Plugin-only routes (no scope required; `binding = SelfPlugin`, or `Page` for the
processes, which only a page has):

| Method & path                                         | Purpose                                                              |
| ----------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /api/plugin-tabs/self/configuration`             | Non-secret config, project values over global over defaults.         |
| `GET /api/plugin-tabs/self/storage`                   | List keys.                                                           |
| `GET/PUT/DELETE /api/plugin-tabs/self/storage/{key}`  | Own key/value store (value ≤ 256 KiB, ≤ 500 keys).                   |
| `POST /api/plugin-tabs/self/net/fetch`                | Egress relay (§4.5).                                                 |
| `POST /api/plugin-tabs/self/exec`                     | Run one of the tab's `commands` (§4.6).                              |
| `POST /api/plugin-tabs/self/backend`                  | One request to the tab's native backend (§4.7).                      |
| `PUT /api/plugin-tabs/self/indicators`                | Show or clear the tab's indicators (§4.8).                           |
| `GET/POST /api/plugin-tabs/self/processes`            | A page's long-running commands: list, start (§11.5).                 |
| `DELETE /api/plugin-tabs/self/processes/{process_id}` | Stop one of them (§11.5).                                            |
| `GET /api/plugin-tabs/ws`                             | Plugin socket (§4.4); token in subprotocol `cadencr-plugin.<token>`. |

The policy table (`packages/plugins/src/plugin_tabs/policy.rs`) is one ordered list of
`{method, path, scope, binding, tier}`. It drives enforcement, the filtered
OpenAPI document (`dump-openapi --plugin-surface`, operations tagged with
`x-cadencr-scope` and `x-cadencr-tier`) and the SDK's generated client.
`tier` is `stable` or `proposed`: a `proposed` route may still change.

Never reachable with a plugin token: auth/remote pairing, installers and
provider lifecycle, MCP control, database maintenance, settings other than the
plugin's own, plugin enablement/consent/grants/authoring themselves.

### 4.4 Plugin socket

`GET /api/plugin-tabs/ws`, same `WsEnvelope` as `/ws`. Client actions, domain
`plugin`:

- `subscribe {topic, params?}` → reply `subscribed {subscription_id}` or an
  `error {code, message}` reply.
- `unsubscribe {subscription_id}`.
- `backend.request {method, params?, timeout_ms?}` → `backend.response
  {result?}` or `{error?: {code, message}}`; relay failures are correlated
  `error {code, message}` replies. The authenticated grant selects the
  backend; extra plugin/project/conversation parameters never change it.

Server events: `{domain:"plugin", action:"event", payload:{subscription_id,
topic, seq, envelope:{domain, action, payload}}}` — `seq` is per subscription,
starting at 1; `envelope` is the internal event, forwarded unchanged.

| Topic            | Scope            | Source                                              | Binding                       |
| ---------------- | ---------------- | --------------------------------------------------- | ----------------------------- |
| `git.status`     | `git:read`       | `git_watcher` (`git/status`)                        | grant feature                 |
| `session.stream` | `agent:observe`  | feature sender registry (session domain, read-only) | grant feature                 |
| `files.changes`  | `files:read`     | file watcher                                        | grant feature                 |
| `forge.status`   | `forge:read`     | forge status                                        | grant feature / project       |
| `feature.events` | `features:read`  | feature events                                      | filtered to the grant project |
| `session.status` | `workspace:read` | app session status                                  | none                          |
| `backend.events` | native consent   | native protocol-v2 events, `params: {topic}`        | grant plugin and feature      |
| `exec.processes` | —                | the page's long-running commands changed (§11.5)    | grant plugin, pages only      |

A plugin socket never accepts session-control actions (prompt, permission,
interrupt…). Outbound envelopes not matching a live subscription are dropped.

- The `subscribed` reply always precedes the subscription's first event.
- One source per topic per socket (per native topic for `backend.events`): a repeated `subscribe` to a topic gets its
  own `subscription_id` and `seq` but shares the source, and receives a
  `resync` before its first event (it missed the snapshot). The source stops
  when its last subscription leaves (≤ 32 subscriptions per socket).
- `{domain:"plugin", action:"resync", payload:{subscription_id, topic}}` means
  events were lost: refetch. Outbound frames queue on a bounded queue (256);
  when it is full, events are dropped and their subscription is owed a
  `resync`, delivered before its next event or as soon as the queue drains. A
  client that leaves even replies unread is closed with 1008.
- `session.stream` is filtered at the source (only the read-only session
  actions, never replies) and buffered per subscription up to 256 frames; a
  subscription that falls behind drops its backlog and gets a `resync`. The
  agent stream never waits on a plugin.
- Inbound frames are ≤ 1 MiB + 4 KiB, with native params separately limited
  to 1 MiB. Subscription actions are ≤ 20/s; native requests have a separate
  ≤ 200/s budget and ≤ 64 pending calls. Past a budget, frames are dropped
  with one `RATE_LIMITED` error per second, and 5 seconds over budget in a row
  close the socket with 1008.

### 4.5 Egress relay

Bytes travel raw both ways; nobody base64-encodes or JSON-parses a payload.

Request: `POST /api/plugin-tabs/self/net/fetch?url=<urlencoded absolute
URL>&method=<GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS>` (method defaults to
`GET`), plugin token as usual, optional header `x-cadencr-net-headers: <JSON
object of string values>` (≤ 16 KiB, ASCII — escape anything else as
`\uXXXX`; the SDK does; a non-ASCII value goes upstream as UTF-8), body = the raw upstream request body
(`application/octet-stream`, ≤ 10 MiB; empty = none).

Response when the upstream answered, whatever its status: **200** with
`x-cadencr-net-status: <upstream status>`, `x-cadencr-net-headers: <JSON
object of the filtered upstream headers>` (lowercase names, repeated headers
joined with `, `), body = the raw upstream body. Relay failures keep the
normal `{error, code}` JSON with a non-200 status and **no**
`x-cadencr-net-status`: 403 `PLUGIN_NETWORK_DENIED`, 400
`PLUGIN_TAB_SECRET_UNKNOWN` / `BAD_REQUEST`, 429 `PLUGIN_NETWORK_BUSY`, 504
`PLUGIN_NETWORK_TIMEOUT`, 502 `PLUGIN_NETWORK_FAILED` /
`PLUGIN_NETWORK_TOO_MANY_REDIRECTS` / `PLUGIN_NETWORK_RESPONSE_TOO_LARGE`. CORS
allows the request header and exposes both response headers.

- The URL's origin must be in `network.allowed_origins` (403
  `PLUGIN_NETWORK_DENIED`); URLs carrying credentials are refused.
- Every hop's host is resolved once and the answers pinned for that hop's
  connection; a loopback, private, link-local or otherwise non-public address
  is refused (403 `PLUGIN_NETWORK_DENIED`) unless the origin's host is
  literally `localhost` or `127.0.0.1`. This closes DNS rebinding; an IP
  literal origin is held to the same rule. No proxy is used.
- Redirects are followed by hand, only within allowed origins (max 5), each
  hop re-checked; 303 (and 301/302 after a POST) become a body-less GET, and
  `Authorization` and secret-bearing headers never cross to another origin.
- Timeout 30 s, response ≤ 10 MiB, at most 4 requests in flight per plugin.
- `{{secret:<key>}}` placeholders in header values are replaced server-side
  with the plugin's secret config values; unknown secrets are a 400.
  Hop-by-hop and `cookie` headers are stripped from both directions.

### 4.6 Commands (`exec.run`)

`POST /api/plugin-tabs/self/exec` `{program, args?: string[], timeout_ms?}`
(plugin token) runs `program` for the tab:

- `program` must equal one of the granted manifest's `commands[].program`, and
  `args` start like one of its `allowed_args` when it has some
  (403 `PLUGIN_EXEC_DENIED`). `program` is resolved on the service's `PATH` — the
  user's login-shell `PATH` (422 `PLUGIN_EXEC_NOT_FOUND`).
- No shell: `args` are passed as is (≤ 256, ≤ 128 KiB in total, no NUL). The
  working directory is the grant's conversation folder (its worktree, or the
  project folder without one). A page has no conversation: its commands run in
  a folder of its own, `~/.cadencr/plugins/tab-state/<plugin_id>`, created with
  mode `0700` and kept across updates.
- The same direct-exec policy as managed providers: `CADENCR_*` and `VITE_*`
  variables removed, CPU/memory limits, the whole process tree killed when the
  command times out (`timeout_ms` 1–120 000, default 30 000; 504
  `PLUGIN_EXEC_TIMEOUT`) or writes more than 1 MiB to a stream (502
  `PLUGIN_EXEC_OUTPUT_TOO_LARGE`). ≤ 4 commands at a time per tab (429
  `PLUGIN_EXEC_BUSY`); any other failure to run is 502 `PLUGIN_EXEC_FAILED`.
- 200 `{exit_code: number|null, success, stdout, stderr, duration_ms}` for any
  exit status; output is UTF-8, lossily decoded.

Every request — run, refused or failed — is recorded in memory for the tab
and conversation (program, arguments cut to 1 024 characters, outcome, exit
code, duration; the last 50) and shown to the user in the tab's **Activity**
dialog (`GET /api/plugin-tabs/{id}/activity`). A tab cannot read that log. The
renderer checks only a request's shape; every bound is the service's, so a
refused request is recorded too.

### 4.7 Native backend (`backend.request`)

`POST /api/plugin-tabs/self/backend` `{method, params?, timeout_ms?}` (plugin
token) relays one request to the tab's backend, starting it first if it is
not running. One backend runs per tab and conversation, shared by that
conversation's open instances. The stdio contract between Cadencr and the
backend is specified, normatively, in
[`TAB_BACKEND_PROTOCOL.md`](TAB_BACKEND_PROTOCOL.md); this section covers how
the service resolves, starts, relays to and stops it.

Protocol `1` keeps the HTTP broker path. Protocol `2` uses the authenticated
plugin socket for guest requests and subscriptions; the HTTP endpoint stays
available for backend compatibility. `backend.subscribe(topic, handler)`
resolves after registration, starting the process if necessary. Topics and
payloads belong to the plugin. Native events carry a host-owned `run_id` and
process-wide `seq`; the outer subscription sequence detects losses even when
only one native topic is selected.

The slot's native queue holds 64 events. A lagged receiver, process start or
stop owes a resync; process exit and invalid native events also yield visible
subscription errors. A subscription follows subsequent explicitly started
processes in the same slot. Neither the service nor broker replays a method
after disconnect, timeout or restart.

The broker also limits each guest subscription to 32 unacknowledged native
events on its `MessagePort`. The SDK acknowledges consumption automatically,
including duplicates and callbacks that throw. A stalled guest drops further
events and receives a resync when capacity returns. Repeated error and resync
notifications are coalesced until an event is acknowledged.
The guest's `streams.*` methods are for built-in topics; native subscriptions
use `backend.*`, including their consumption acknowledgements.

- 403 `PLUGIN_BACKEND_UNDECLARED` without a `backend` in the granted manifest.
- **Marketplace tabs.** A signed tab package ships its backend as one
  single-executable archive per platform (`tab.distribution.binary`); the
  installer downloads only this platform's, verifies it against the signed
  size and digests, and stores the executable (`0500`, read-only) at its
  `cmd` in the immutable revision, beside `backend.tar.gz`. A package without
  a binary for this platform is not installed (409
  `MANAGED_TAB_PLATFORM_UNSUPPORTED`), nor is one whose backend speaks a
  protocol, or ships for a platform, this Cadencr does not know (409
  `MANAGED_TAB_NEEDS_NEWER_APP`: a newer Cadencr may install it).
  Before each start the executable is hashed against its signed
  `executable_sha256` (409 `PLUGIN_BACKEND_TAMPERED` when it differs); a
  revision without this platform's binary is 422
  `PLUGIN_BACKEND_UNAVAILABLE_ON_PLATFORM`, like a local tab's. A running
  backend holds its revision,
  so an update never removes the folder under it.
- **Revocation.** Marketplace tabs have their own signed blocklist feed
  (`CADENCR_MANAGED_TAB_BLOCKLIST_URL`, `kind: "tab-blocklist"`, see
  `MARKETPLACE_RELEASE_CONFIG.md`), refreshed at startup, every 10 minutes and
  on each tab catalog refresh; `GET /api/marketplace/tabs/policy` reports its
  state (`not_configured`, `fresh`, `stale`, `missing`). An entry matches by
  id, version range, archive or executable digest. A listed tab's summary is
  `status: "blocked"` with `blocked_reason` (effective off); its running
  backends are stopped first ("it was blocked" in Activity), then its grants
  are revoked, and its assets, grant mint, enablement, configuration and
  consent answer 403 `PLUGIN_TAB_BLOCKED`. Install and update of a listed
  revision are 409 `MANAGED_TAB_BLOCKED`; removing it stays allowed. Any
  authenticated cached policy blocks, even an expired one. When a feed is
  configured but no fresh policy is cached, install, update and backend start
  are 409 `MANAGED_TAB_POLICY_UNAVAILABLE` — the tab's page keeps working,
  and a backend already running keeps serving. A build without the tab feed is
  treated the same way: no install, update or backend start.
- **Binaries only.** A backend is a native executable shipped in the tab
  folder, one per platform — never a script, an interpreter or a program on
  `PATH`, so what the user consents to is that file. The former
  `command`/`args` launch line is refused (`BACKEND_COMMAND_REMOVED`, §3).
  Rust is the recommended language: the
  [`cadencr-tab-backend`](../packages/tab-backend-sdk-rs/) crate implements
  the protocol, so a backend is one handler function. Any toolchain that
  produces a native binary and implements the protocol works.
- **Manifest.** `"backend": {"reasoning", "protocol": 1, "binary": {…}}`,
  `binary` mapping a platform key — `darwin-aarch64`, `darwin-x86_64`,
  `linux-x86_64` — to a path relative to the tab folder (rules in §3).
- **Platform resolution.** The service runs the `binary` entry of the platform
  it was built for (`TabPlatform::current()`). A tab that declares none for
  it — or a Cadencr running where tab backends are not supported (Windows,
  Linux on ARM) — gets 422 `PLUGIN_BACKEND_UNAVAILABLE_ON_PLATFORM` and
  nothing is spawned. The summary says so ahead of time:
  `backend_availability` is `available` (a binary is declared here, which may
  still be unbuilt or refused) or `unavailable_on_platform`.
- **Checks before every start** (`cadencr_plugin_core::tab::check_backend_binary`,
  shared with the folder inspection and `cadencr plugin validate`): the path
  must resolve — symlinks followed — to a regular, executable file inside
  the tab folder, native for the OS by its magic bytes: Mach-O, thin or
  universal, for Darwin; ELF for Linux. For `darwin-aarch64` its arm64 code
  must also carry a code signature (ad hoc is enough; the Apple linker, so
  `cargo build`, signs arm64 output by default), since macOS kills unsigned
  arm64 code on launch. Refusals: 422 `PLUGIN_BACKEND_NOT_NATIVE` (a `#!`
  script, a foreign format, a malformed Mach-O), 422
  `PLUGIN_BACKEND_UNSIGNED`, 422 `PLUGIN_BACKEND_UNAVAILABLE` (not built
  yet, not executable, outside the folder, its state folder cannot be
  created, or it cannot start; 503 while Cadencr is quitting). Each refusal
  is also written to the backend's log in Activity. A refused start spawns
  nothing, but checks (and, for a marketplace tab, hashes) the binary again:
  after 3 refusals within 60 s the next starts are answered 503
  `PLUGIN_BACKEND_START_FAILING` without checking, until the oldest refusal
  ages out of the window or the user allows a restart from the Activity
  dialog. The Activity status (`GET …/activity`, `backend`) names the last
  refusal (`start_error`) and says when starts are held (`restart_held`: this,
  a crash loop or a protocol mismatch), which is when the dialog offers
  **Allow restart**. These checks run off the supervisor's
  lock: a slow one holds up only that tab in that conversation.
- **Process.** No shell, no arguments; working directory = the tab folder
  (canonical). The backend must treat that folder as read-only: a
  marketplace tab's is an immutable revision, published read-only even for
  its owner (folders and executables `0500`, other files `0400`; retention
  restores the owner's write bit on the folders it has proven are its own
  before reclaiming them). Its writable place is
  `state_dir`, sent in `hello`: `~/.cadencr/plugins/tab-state/<plugin_id>`,
  outside the tab folder, created with mode `0700` before the backend starts
  and kept across runs and updates. It is per tab, not per conversation: the
  tab's backends in other conversations see the same folder and must
  coordinate. The same direct-exec policy as §4.6 applies (no
  `CADENCR_*`/`VITE_*` variables, the memory limit, its own process tree,
  owned and terminated with it) except the CPU-time limit: a backend lives
  as long as its tab stays open, for days if need be, and `exec.run`'s
  one-hour CPU ceiling would kill a busy one.
- **Handshake.** The host writes `hello` (the conversation, its folder,
  `state_dir`, the scopes and the backend's own API token) and requires
  `{"type":"ready","protocol":<backend.protocol>}` as the first stdout line
  within 5 s; no request is written before it. (Host leniency: the first
  start of a given binary file in a Cadencr process — a new install, a
  rebuild — gets 20 s, since macOS assesses a freshly written executable on
  its first launch; authors must still meet 5 s.) No `ready` in time is 504
  `PLUGIN_BACKEND_NOT_READY`; the process is stopped and the run counts as a
  crash. Any other first line or protocol is 502
  `PLUGIN_BACKEND_PROTOCOL_MISMATCH`: the process is stopped, and since the
  same binary would fail the same way, no further start is attempted until
  the user allows a restart from the Activity dialog
  (`DELETE …/backends/{feature_id}`).
- **Requests.** `{"type":"request","id":"<n>","method","params"}` lines;
  `{"type":"response","id","result"|"error"}` lines back, in any order. Any
  other stdout line is ignored and noted in the log; a line over 4 MiB is
  dropped. stderr is the log: the last 200 lines are kept and shown in
  Activity.
- **Its own Cadencr access.** `api.token` is a grant minted for the backend:
  the tab's consented scopes, bound to the conversation and its project,
  checked by the same policy table (§4.3, §6.1). It is never the main token,
  is passed on stdin (never in arguments or the environment), lives as long
  as the process — however long that is — and is revoked when it stops.
- **Answers.** 200 `{result}` or `{error: {code, message}}` — the backend's
  own error, passed through. Relay failures: 429 `PLUGIN_BACKEND_BUSY` (≤ 16
  in flight), 504 `PLUGIN_BACKEND_TIMEOUT` (`timeout_ms` 1–120 000, default
  30 000, counted from the request, the whole start of a backend not yet
  running included), 502 `PLUGIN_BACKEND_EXITED` (it exited before answering). 400
  for a `method` outside 1–128 chars or `params` over 1 MiB of JSON.
- **Lifecycle.** An open instance of a tab with a backend holds a presence
  lease (`PUT /api/plugin-tabs/{id}/presence/{lease_id}` `{feature_id}`, main
  token). The desktop window holds one per open tab instance (conversation
  and tab) — owned by the tab strip, not by the tab's on-screen view: taken
  when the tab is placed, renewed every minute while it stays in its
  conversation's tab strip — shown or hidden, its conversation on screen or
  not (another conversation, Settings), idle or not — and released (`DELETE`)
  when the tab is closed, or once it may not run (turned off, blocked,
  removed, invalid, no build for this platform). A tab shown in place of a
  built-in (§10), which has no close, holds one in each conversation whose
  page showed it since the app started, released once it no longer replaces
  the built-in there. Deleting a conversation
  (or its project) or archiving it releases every lease held in it, from
  every client. A window that still shows it gets no error: once it is
  deleted, a renewal answers 404 `PLUGIN_TAB_CONVERSATION_NOT_FOUND` and the
  desktop stops renewing; while it is archived, renewals answer 409
  `PLUGIN_TAB_CONVERSATION_ARCHIVED` and go on, so unarchiving it takes the
  lease back within a minute. After a restart, a
  conversation's tabs take theirs when its saved layout is first loaded (its
  first visit, which precedes any backend use); unrenewed, a lease lapses
  after 3 minutes, so a window that quits leaves none behind. The
  backend is stopped (stdin closed, then its process tree terminated after
  2 s) when no instance of the tab has held a lease in its conversation for
  30 s (checked every 10 s: 30–50 s after the tab closes in practice), when
  its grant is revoked (permissions changed, tab turned off or removed), when
  an accepted update replaces its revision, or from the Activity dialog; the
  Activity says which (`exit_reason`: "its tab was closed", "its permissions
  changed", "its tab was updated", "stopped from the tab's Activity", "its
  tab was removed", "exited with status N",
  …). Removing a marketplace tab stops its backends and waits for them to
  exit, so its revision is reclaimed; one still running then releases it
  when it exits. Exiting with status 0 after `ready` is a normal stop; a
  non-zero status, a signal Cadencr did not send, or exiting before `ready`
  (whatever the status) is a crash. After 3 crashes within a minute it is not restarted (503
  `PLUGIN_BACKEND_CRASHING`) until the user clears it from the Activity
  dialog (`DELETE …/backends/{feature_id}`).
- **Consent.** The permissions hash (§3) covers the backend as
  `{"protocol", "binary": {<platform>: <path>}}`: declaring a backend,
  changing its protocol, or adding or moving a platform's binary asks for
  consent again; its `reasoning` does not. A local tab's binaries are
  identified by path only — the user consents to whatever its author builds
  there, so a rebuild at the same path does not ask again. A marketplace
  tab's hash also covers its signed binary for the platform Cadencr runs on,
  as `"digests": {<platform>: <executable_sha256>}` beside `binary` (omitted
  for local tabs, which keep their hash; a manifest cannot declare it, the
  `backend` object is closed): a new binary asks again, a rebuild of another
  platform's does not. An update that changes the hash of a tab the user
  accepted, and that asks for something its plugin is not allowed (§3), is
  **staged** beside the installed revision, which keeps running:
  the summary's `pending_update` lists what it would run (its
  `backend_binary` — `platform`, `protocol`, `executable_sha256` — beside the
  summary's own `backend_binary`, the installed one, so a binary-only update
  shows what changed), consenting to its
  `permissions_hash` (`PUT …/consent`) promotes it and restarts the backend
  on it, and `DELETE /api/marketplace/tabs/{id}/pending` discards it.
- **Validation.** `cadencr plugin validate <folder> --kind tab` reports every
  platform's binary that is missing or not native, then runs this platform's
  built binary through `cadencr_tab_backend::conformance` (the tab folder as
  working directory, a temporary `state_dir`): `ready`, an error response
  for an unknown method, survival of malformed lines, two concurrent
  requests, exit with status 0 within 2 s of stdin closing, and a clean
  stdout. A failed check fails the command with
  `TAB_BACKEND_CONFORMANCE_FAILED` (the failed checks, the full report and
  the backend's last stderr lines); an unbuilt binary stays a
  `BACKEND_UNAVAILABLE` warning. `--no-run` skips the run, for machines that
  cannot execute the binary.

| Code                                     | Status | When                                                            |
| ---------------------------------------- | ------ | --------------------------------------------------------------- |
| `PLUGIN_BACKEND_UNDECLARED`              | 403    | The granted manifest has no `backend`.                          |
| `PLUGIN_BACKEND_TAMPERED`                | 409    | A marketplace binary that differs from its signed digest.       |
| `PLUGIN_BACKEND_UNAVAILABLE_ON_PLATFORM` | 422    | No binary for this platform (declared or installed).            |
| `PLUGIN_BACKEND_NOT_NATIVE`              | 422    | A script, a foreign format or a malformed Mach-O.               |
| `PLUGIN_BACKEND_UNSIGNED`                | 422    | Unsigned arm64 code on Apple silicon.                           |
| `PLUGIN_BACKEND_UNAVAILABLE`             | 422    | Missing, not executable, outside the folder, cannot start.      |
| `PLUGIN_BACKEND_NOT_READY`               | 504    | No `ready` within 5 s (20 s on a first start); a crash.         |
| `PLUGIN_BACKEND_PROTOCOL_MISMATCH`       | 502    | Wrong first line or protocol; no start until reset in Activity. |
| `PLUGIN_BACKEND_EXITED`                  | 502    | It exited before answering.                                     |
| `PLUGIN_BACKEND_CRASHING`                | 503    | 3 crashes within 60 s; no start until reset in Activity.        |
| `PLUGIN_BACKEND_START_FAILING`           | 503    | 3 refused starts within 60 s; none checked until one ages out.  |
| `PLUGIN_BACKEND_BUSY`                    | 429    | 16 requests already in flight.                                  |
| `PLUGIN_BACKEND_TIMEOUT`                 | 504    | No answer within `timeout_ms`.                                  |
| `PLUGIN_TAB_BLOCKED`                     | 403    | The tab is on the signed tab blocklist.                         |
| `MANAGED_TAB_POLICY_UNAVAILABLE`         | 409    | No fresh signed policy, a build without the feed included.      |

The backend is **not sandboxed**: it can do anything the user can. The policy
table bounds only what it can reach _through Cadencr_.

### 4.8 Indicators (`ui.setIndicators`)

A tab can say up to three things about its conversation, whether or not that
conversation is on screen: `client.ui.setIndicators([{icon, text?, tone?,
tooltip?}, …])`, or `[]` to clear them. Its button shows them all; the
conversation's sidebar row shows the **first**, drawn the same way, and tells
the others on hover. It needs no permission: it reads nothing, and the user
hides every plugin's from the sidebar with the "Plugin indicators" display
option (`sidebar_row_plugins`).

- **Value.** `icon` is one of the names below, drawn by Cadencr so that it
  follows the theme; a plugin cannot send its own. `text` is at most 4
  characters; without it, the icon stands alone. `tone` colors both: `neutral`
  (default), `info`, `success`, `warning` or `error`. `tooltip` is one sentence
  of at most 200 characters, said on hover with the plugin's name and the
  list's age. Blank text counts as none. Anything else is refused:
  `BAD_REQUEST` from the SDK and the broker; from the service, 400
  `BAD_REQUEST` over a limit and 422 for an unknown icon, tone or field.
- **Icons.** `check`, `x`, `alert`, `info`, `question`, `clock`, `hourglass`,
  `play`, `pause`, `stop`, `refresh`, `bug`, `test`, `build`, `rocket`,
  `package`, `tag`, `commit`, `branch`, `pull-request`, `merge`, `message`,
  `bell`, `mail`, `user`, `users`, `eye`, `server`, `database`, `cloud`,
  `globe`, `terminal`, `activity`, `gauge`, `zap`, `file`, `folder`, `list`,
  `link`, `lock`, `shield`, `star`, `flag`, `calendar`, `money`.
- **Where.** One list per plugin and conversation; each call replaces the last
  one. `ui.setBadge` stays on the button only, and takes the indicators' place
  there while the view sets one. A page and an editor contribution have no
  conversation row to speak on: the capability is not announced and the call is
  refused.
- **Lifetime.** The service keeps the last list: hiding the conversation, which
  closes the tab's view after 30 s, and restarting Cadencr leave it. It goes
  when the tab clears it, when the tab is closed (or gives a built-in's place
  back, §10), and when the plugin may no longer run in the project: turned off,
  consent lost, blocked, removed. Turning it on again brings nothing back. A
  local tab's `tab.json` that is broken while its author edits it takes nothing
  away.
- **Updating it with the conversation closed** takes a native backend, which
  runs as long as its tab is open somewhere: it calls
  `PUT /api/plugin-tabs/self/indicators` `{indicators: […]}` with its own token
  (§4.7). Once its tab is closed the call answers 409 `PLUGIN_TAB_CLOSED`,
  unless the list is empty.
- **How often.** Once per change, and a few times a minute at most: a person
  reads it. Setting the same list again costs little, it only moves the date
  once a minute, so a backend that polls can report at every pass. The SDK sends
  one list at a time and, of those asked for meanwhile, only the last.
- **Live.** `app/subscribe.plugin_indicator_events` sends
  `app/plugin_indicators_changed` `{feature_id, plugin_id, shown|null}`; an
  empty payload means "read the list again" (events were lost).

## 5. Electron host

### 5.1 Guest views

- Scheme `cadencr-tab` registered privileged (`standard`, `secure`,
  `supportFetchAPI`, `stream`) before `app.ready`.
- One `WebContentsView` per instance, partition `persist:cadencr-tab:<id>`,
  `sandbox`, `contextIsolation`, no Node, `webSecurity`, no `webviewTag`, a
  minimal preload (`electron/preload/plugin-tab.ts`) that only forwards the
  port.
- The partition's `protocol.handle('cadencr-tab')` serves only
  `cadencr-tab://<own id>/…` by relaying to `GET /api/plugin-tabs/{id}/assets/…`.
- Denied: permission requests and checks, `window.open`, navigation away from
  `cadencr-tab://<id>/`, any non-`cadencr-tab:`/`devtools:` request
  (`webRequest`), downloads, WebRTC non-proxied UDP.
- `setBackgroundColor(theme background)`; theme CSS injected with `insertCSS`
  before first paint and replaced on change.
- The app zoom applies to the guest too, from its first document and on every
  change, so its text keeps the size of the text around it. A plugin has nothing
  to do.
- Bounds come from a renderer placeholder element (same math as the browser
  tab: zoomed CSS px → DIP). Views are hidden while a React overlay suppresses
  native views (`useSuppressBrowserView`).
- At most 6 live guests; the least recently shown hidden guest is destroyed and
  recreated on demand. `state` (§7) survives recreation.
- A crashed guest shows a placeholder with **Reload**; only `reload` recreates
  it. An entry document answering HTTP ≥ 400 is reported as `load-failed` and
  never receives a port.
- Instance ids match `^[A-Za-z0-9_.:-]{1,200}$`. The renderer bridge is
  `desktopBridge.pluginTabs` (`open`, `setBounds`, `setVisible`, `reload`,
  `close`, `openDevTools`, `focus`, `setTheme`, `setAppShortcuts`,
  `setTabShortcuts`, `onEvent`, `onAppShortcut`); shared types live in
  `packages/desktop/src/shared/plugin-tab-host.ts`.
- **Keyboard.** A focused guest receives its keys before the renderer, so
  the main process matches each key down first (`before-input-event`,
  `plugin-tab-shortcuts.ts`), with the renderer's layout-aware matcher:
  1. Cadencr's shortcuts win. Every shortcut of the `global`, `feature` and
     `feature-panes` scopes holding `mod`, `ctrl` or `alt`, as currently
     bound (`setAppShortcuts`, `lib/plugin-tabs/tab-shortcuts.ts`), is taken
     from the page: focus returns to the renderer, which dispatches the same
     key from its body, so it runs exactly as if pressed there. `⌘Q` stays
     with the application menu.
  2. The tab's own `shortcuts` (`setTabShortcuts`, per instance) are taken
     from the page too and delivered to it as a `shortcut {id}` event (§7).
     One on the same keys as a Cadencr shortcut never fires: it is left out
     of `hello.shortcuts`, and Settings → Plugins lists it as not
     available, naming the Cadencr shortcut. The cheatsheet (`⌘⇧?`) lists
     the active ones of the current project's tabs and of the pages.
  3. Every other key reaches the page.

### 5.2 Asset responses

The entry is requested as `GET /api/plugin-tabs/{id}/assets/` (empty path).
The Electron relay re-applies the CSP and `nosniff` if a response lacks them;
a CSP header on a `protocol.handle` response is enforced by Electron. The service sets `Content-Type`, `X-Content-Type-Options: nosniff`, and

```
Content-Security-Policy: default-src 'none'; script-src 'self' 'wasm-unsafe-eval';
  style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;
  connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none';
  form-action 'none'
```

Paths resolve under the **web root** — the directory holding `entry` (usually
`dist/`) — with realpath containment, so a bundle's relative URLs work and
sources or `tab.json` are never reachable; dot-files and `node_modules` are
never served.

### 5.3 Port bootstrap

On every guest load the main process creates a `MessageChannelMain`, sends one
end to the guest (`cadencr-tab:port`) and the other to the main window
(`plugin-tab:port`, `{instanceId}`), after the guest's `load` event. Both
preloads forward their end to their page with `window.postMessage` — the guest
receives `{type: "cadencr-tab:port"}`, the renderer `{type:
"cadencr-plugin-tab:port", instanceId}` (check `event.source === window`). The
SDK listens from module evaluation so an early port is never missed. Theme CSS
is inserted by the guest preload (`webFrame.insertCSS`) before the first
script runs. The broker replaces any previous port for that
instance and waits for `hello`.

## 6. Scopes

| Scope                   | Grants                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `features:read`         | The bound project and feature, their features list, feature events.                                              |
| `git:read`              | Status, diff, log, branches of the bound feature; `git.status` stream.                                           |
| `forge:read`            | PR/MR status of the bound feature; `forge.status` stream.                                                        |
| `files:read`            | File tree and file contents in the bound worktree; `files.changes`.                                              |
| `agent:observe`         | Agent session history of the bound feature; `session.stream`.                                                    |
| `workspace:read`        | Projects and features across the workspace; `session.status`.                                                    |
| `projects:read`         | Project names and the repository each one's `origin` names (§11.3).                                        |
| `issues:read`           | The issues of those repositories, their comments and images (§11.3).                                 |
| `issues:write`          | Comment on those issues, close and reopen them (§11.3).                                              |
| `pulls:read`            | The pull requests of those repositories, their code included, and what agents found in them (§11.6). |
| `pulls:write`           | Review them, comment, answer, resolve threads, change their state (§11.6). Not merging.              |
| `pulls:merge`           | Merge them, each confirmed by the user in Cadencr (§11.6).                                           |
| `conversations:prepare` | Pages only: open a composer for the user to send, and follow the conversations started so (§11.2).               |

A page can request `workspace:read` and those listed after it: the others need the
conversation a tab is shown in. A tab can request all but `conversations:prepare`,
whose composer belongs to a page. Anything else is `PERMISSION_UNAVAILABLE`.

Always available, no scope: context, theme, `state`, `storage`, `config`,
`ui.*`. `net.fetch` requires `network.allowed_origins`, `exec.run` a listed
program in `commands`, `backend.request` a `backend`.

File paths in `git:read` routes, returned and accepted, are relative to the
root of the Git checkout. `files:read` routes use paths relative to the
feature's editor root (`/api/editor/root`). The two differ when a project is
registered on a subdirectory of a repository (a monorepo package): `git:read`
then lists changes across the whole checkout, with paths that include the
subdirectory, and a changed file outside the subdirectory cannot be opened
through `files:read`. `GET /api/git/path-prefix` (`git:read`) returns that
subdirectory as `prefix` (`packages/app`, empty at the checkout root): strip
`prefix/` from a Git path to get its editor path; a Git path without it lies
outside the editor root.

### 6.1 Policy table (v1)

The entries of `packages/plugins/src/plugin_tabs/policy.rs`, in order; every one is tier
`proposed`. A route listed twice passes when either entry holds. On any bound
entry, every `feature_id` / `project_id` query parameter present must also
name the grant's.

| Method | Path                                                         | Scope                   | Binding                  |
| ------ | ------------------------------------------------------------ | ----------------------- | ------------------------ |
| GET    | `/api/features/{id}`                                         | `features:read`         | FeaturePath(id)          |
| GET    | `/api/features/{id}/working-dir`                             | `features:read`         | FeaturePath(id)          |
| GET    | `/api/features`                                              | `features:read`         | ProjectQuery(project_id) |
| GET    | `/api/features/activity`                                     | `features:read`         | ProjectQuery(project_id) |
| GET    | `/api/git/status`                                            | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/diff`                                              | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/file-diff`                                         | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/changed-files`                                     | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/uncommitted-files`                                 | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/stats`                                             | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/commit-log`                                        | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/commit-graph`                                      | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/file-content`                                      | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/blame`                                             | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/path-prefix`                                       | `git:read`              | FeatureQuery(feature_id) |
| GET    | `/api/git/branches`                                          | `git:read`              | ProjectQuery(project_id) |
| GET    | `/api/git/branch`                                            | `git:read`              | ProjectQuery(project_id) |
| GET    | `/api/git/pr`                                                | `forge:read`            | FeatureQuery(feature_id) |
| GET    | `/api/git/pr/comments`                                       | `forge:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/root`                                           | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/tree`                                           | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/tree-all`                                       | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/tree-count`                                     | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/read`                                           | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/search`                                         | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/editor/content-search`                                 | `files:read`            | FeatureQuery(feature_id) |
| GET    | `/api/features/{feature_id}/sessions`                        | `agent:observe`         | FeaturePath(feature_id)  |
| GET    | `/api/features/{feature_id}/agent-state`                     | `agent:observe`         | FeaturePath(feature_id)  |
| GET    | `/api/features/{feature_id}/message-preview`                 | `agent:observe`         | FeaturePath(feature_id)  |
| GET    | `/api/features/{feature_id}/row-summary`                     | `agent:observe`         | FeaturePath(feature_id)  |
| GET    | `/api/features/{id}/pending-gate`                            | `agent:observe`         | FeaturePath(id)          |
| GET    | `/api/projects`                                              | `workspace:read`        | Unbound                  |
| GET    | `/api/features`                                              | `workspace:read`        | Unbound                  |
| GET    | `/api/features/activity`                                     | `workspace:read`        | Unbound                  |
| GET    | `/api/features/recent`                                       | `workspace:read`        | Unbound                  |
| GET    | `/api/features/active`                                       | `workspace:read`        | Unbound                  |
| GET    | `/api/features/pinned`                                       | `workspace:read`        | Unbound                  |
| GET    | `/api/plugin-tabs/self/projects`                             | `projects:read`         | Unbound                  |
| GET    | `/api/plugin-tabs/self/issues`                               | `issues:read`           | Unbound                  |
| GET    | `/api/plugin-tabs/self/issues/{number}`                      | `issues:read`           | Unbound                  |
| GET    | `/api/plugin-tabs/self/issues/{number}/comments`             | `issues:read`           | Unbound                  |
| GET    | `/api/plugin-tabs/self/issues/{number}/image`                | `issues:read`           | Unbound                  |
| POST   | `/api/plugin-tabs/self/issues/{number}/comments`             | `issues:write`          | Unbound                  |
| PUT    | `/api/plugin-tabs/self/issues/{number}/state`                | `issues:write`          | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls`                                | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}`                       | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/discussion`            | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/files`                 | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/file`                  | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/image`                 | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/findings`              | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/pulls/{number}/merge`                 | `pulls:read`            | Unbound                  |
| PUT    | `/api/plugin-tabs/self/pulls/{number}/findings/{finding_id}` | `pulls:read`            | Unbound                  |
| POST   | `/api/plugin-tabs/self/pulls/{number}/reviews`               | `pulls:write`           | Unbound                  |
| POST   | `/api/plugin-tabs/self/pulls/{number}/comments`              | `pulls:write`           | Unbound                  |
| POST   | `/api/plugin-tabs/self/pulls/{number}/threads/reply`         | `pulls:write`           | Unbound                  |
| PUT    | `/api/plugin-tabs/self/pulls/{number}/threads/resolved`      | `pulls:write`           | Unbound                  |
| PUT    | `/api/plugin-tabs/self/pulls/{number}/state`                 | `pulls:write`           | Unbound                  |
| POST   | `/api/plugin-tabs/self/pulls/{number}/merge`                 | `pulls:merge`           | Unbound                  |
| DELETE | `/api/plugin-tabs/self/pulls/{number}/merge`                 | `pulls:merge`           | Unbound                  |
| GET    | `/api/plugin-tabs/self/avatar`                               | `issues:read`           | Unbound                  |
| GET    | `/api/plugin-tabs/self/avatar`                               | `pulls:read`            | Unbound                  |
| GET    | `/api/plugin-tabs/self/conversations`                        | `conversations:prepare` | Page                     |
| GET    | `/api/plugin-tabs/self/configuration`                        | —                       | SelfPlugin               |
| GET    | `/api/plugin-tabs/self/storage`                              | —                       | SelfPlugin               |
| GET    | `/api/plugin-tabs/self/storage/{key}`                        | —                       | SelfPlugin               |
| PUT    | `/api/plugin-tabs/self/storage/{key}`                        | —                       | SelfPlugin               |
| DELETE | `/api/plugin-tabs/self/storage/{key}`                        | —                       | SelfPlugin               |
| POST   | `/api/plugin-tabs/self/net/fetch`                            | —                       | SelfPlugin               |
| POST   | `/api/plugin-tabs/self/exec`                                 | —                       | SelfPlugin               |
| POST   | `/api/plugin-tabs/self/backend`                              | —                       | SelfPlugin               |
| PUT    | `/api/plugin-tabs/self/indicators`                           | —                       | SelfPlugin               |
| GET    | `/api/plugin-tabs/self/processes`                            | —                       | Page                     |
| POST   | `/api/plugin-tabs/self/processes`                            | —                       | Page                     |
| DELETE | `/api/plugin-tabs/self/processes/{process_id}`               | —                       | Page                     |
| DELETE | `/api/plugin-tabs/grants/current`                            | —                       | SelfPlugin               |

`changed-files` and `uncommitted-files` list untracked files one by one up to
2,000. Past that, the largest entirely untracked folders are one row each: the
path ends with `/` and `folded_files` says how many files it holds. Such a row
has no diff and no content to fetch. Files beside a tracked one have no such
folder and stay listed, so a list can still be longer. Line counts come from
one bounded read (2,000 untracked files, 64 MiB): past it a row has
`line_count_unavailable`.

### 6.2 Levels

What a tab may do is the union of its manifest's declarations, summarized as
one level (`TabAccessLevel`, `access_level` in the summary) that every surface
names the same way:

| Level         | `access_level` | Declares                         | What Cadencr enforces                                                                                                                                                        | What it does not                                                                                                          |
| ------------- | -------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Read-only     | `ui`           | neither `commands` nor `backend` | Everything: the guest has no network or process of its own; every byte goes through the policy table.                                                                        | —                                                                                                                         |
| Runs commands | `commands`     | `commands`                       | Only the listed programs run, with arguments their `allowed_args` accept, without a shell, in the conversation's folder (a page: its own), bounded and logged (§4.6, §11.5). | What a listed program does with the arguments the tab chooses — most can run any code, so it is trusted like native code. |
| Native code   | `backend`      | `backend`                        | Its Cadencr access (own grant, scopes, binding); its lifecycle (§4.7).                                                                                                       | Anything else: it runs with the user's rights, outside any sandbox.                                                       |

A tab or page of the first level with `issues:write`, `pulls:write` or `pulls:merge` is
named **Acts in your name** instead of Read-only.

The user is told at every step:

- **Consent** (Settings): the dialog leads with the level, lists the programs
  with their reasons, the arguments they accept (or that they accept any),
  whether they may keep running and what running them means, and for native code shows
  the backend's binaries and says it is not sandboxed. For both runs commands
  and native code it requires ticking "I trust this code to run on my computer
  with my rights" before **Allow**, and the service refuses the consent without
  it (`trusts_code`, 422 `PLUGIN_TAB_TRUST_REQUIRED`). For a part of a plugin it
  says that the whole plugin is allowed, and marks what is new to it.
- **Settings card**: a level badge (Read-only / Runs commands / Native code)
  beside the status badge; the permissions block repeats the consent lists.
- **Tab strip**: a terminal glyph (commands) or a chip glyph (native code) in
  the tab's tooltip and in the **+** menu. Not on the trigger itself, where it
  would read as one of the tab's own indicators (§4.8).
- **Activity** (**+** menu → **Activity…** on a focused commands or native
  tab): every command run or refused in this conversation, and the backend's
  state, pid, exit reason and stderr tail, with **Stop**. A page that lists
  commands has it on its title bar, with what it keeps running (§11.5).
- `cadencr plugin validate --kind tab` prints the level, and fails when this
  platform's built backend does not pass the protocol conformance checks
  (§4.7).

A marketplace tab may declare `commands` and a native `backend`. Its install
screen says it runs native code with the user's rights, with the backend's
`reasoning` and the platforms it ships for; the Enable consent dialog keeps
the native-code checkbox. An update that would run something new waits for
review (§4.7) instead of replacing the accepted revision.

## 7. Wire protocol (guest ⇄ broker)

The broker mints a grant when a guest says `hello`, replaces it lazily when it
is within two minutes of expiry (grants live 15 minutes), re-mints once after a
401, and releases it when the guest is recycled, crashes or closes. It caps
`api.request` and `net.fetch` bodies at 2 MiB and never parses plugin payloads:
response bodies travel as transferred `ArrayBuffer`s.

Structured-clone objects over the `MessagePort`, `v: 1`.

```ts
type GuestToHost = { v: 1; kind: "request"; id: string; method: string; params?: unknown };
type HostToGuest =
  | { v: 1; kind: "response"; id: string; result: unknown }
  | {
      v: 1;
      kind: "response";
      id: string;
      error: { code: string; message: string; details?: unknown };
    }
  | { v: 1; kind: "event"; event: string; payload: unknown };
```

| Method                                                            | Params → result                                                                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`                                                           | `{sdkVersion, apiVersions:[min,max]}` → `{apiVersion, instanceId, plugin:{id,version}, context, theme, capabilities: string[], visible}` |
| `api.request`                                                     | `{method, path, query?: Record<string,string>, body?: string (JSON text)}` → `{status, headers, body: ArrayBuffer\|null}`                |
| `streams.subscribe`                                               | `{topic, params?}` → `{subscriptionId}`                                                                                                  |
| `streams.unsubscribe`                                             | `{subscriptionId}` → `null`                                                                                                              |
| `storage.get` / `storage.set` / `storage.delete` / `storage.list` | `{key}` / `{key, value}` / `{key}` / `{}`                                                                                                |
| `state.get` / `state.set`                                         | `{}` → `unknown` / `{value}` (per instance, host memory, ≤ 1 MiB)                                                                        |
| `config.get`                                                      | `{}` → `Record<string, unknown>`                                                                                                         |
| `net.fetch`                                                       | `{url, method?, headers?, body?: ArrayBuffer}` → `{status, headers, body: ArrayBuffer}`                                                  |
| `exec.run`                                                        | `{program, args?, timeoutMs?}` → `{exitCode: number\|null, success, stdout, stderr, durationMs}` (§4.6)                                  |
| `exec.start`                                                      | `{program, args?}` → `ExecProcess` — pages only (§11.5)                                                                                  |
| `exec.list` / `exec.stop`                                         | `{}` → `ExecProcess[]` / `{id}` → `null` once it is gone — pages only (§11.5)                                                            |
| `backend.request`                                                 | `{method, params?, timeoutMs?}` → `{result?}` or `{error?: {code, message}}` — the backend's own answer (§4.7)                           |
| `backend.subscribe`                                               | `{topic, ackResync?}` → `{subscriptionId}`; requires native protocol 2                                                                   |
| `backend.unsubscribe`                                             | `{subscriptionId}` → `null`                                                                                                              |
| `backend.ack`                                                     | `{subscriptionId, seq}` or `{subscriptionId, resyncId}` → `null`; internal SDK consumption acknowledgement                               |
| `ui.toast`                                                        | `{title, description?, variant?: "default"\|"success"\|"error"}`                                                                         |
| `ui.openExternal`                                                 | `{url}` — `https:` only, after a host confirmation                                                                                       |
| `ui.openSettings`                                                 | `{}` → `null` — pages only, while on screen: the form of the page's `configuration`                                                      |
| `conversations.prepare`                                           | `{projectId, draft?, ticket?, about?}` → `null` — pages only (§11.2)                                                                     |
| `conversations.open`                                              | `{featureId}` → `null` — pages only (§11.2)                                                                                              |
| `ui.setBadge`                                                     | `{text: string\|null}` — ≤ 4 chars, shown on the tab trigger                                                                             |
| `ui.setIndicators`                                                | `{indicators: {icon, text?, tone?, tooltip?}[]}` → `null` — tabs only, at most 3: the tab trigger, the first on the sidebar row (§4.8)   |

`storage.get`/`state.get` return `null` when empty, `storage.list` returns
`string[]`; `ui.*`, `storage.set/delete`, `state.set` and
`streams.unsubscribe` return `null`. The broker must accept a repeated `hello`
on the same port (React StrictMode re-mounts). The SDK sets
`data-cadencr-theme`, `data-appearance` and `color-scheme` on `<html>`.

Events: `context.changed {context}`, `theme.changed {theme}`,
`visibility.changed {visible}`, `config.changed {}` (the user saved the page's
settings), `stream.event {subscriptionId, seq, data:
{domain, action, payload}}`, `stream.resync {subscriptionId}` (the plugin
should refetch), `stream.error {subscriptionId, error}`, `shortcut {id}` (one
of the manifest's `shortcuts`, pressed while the tab had focus; §5.1). Events
are additive: a guest ignores one it does not know (`@cadencr/tab-sdk` from
0.2; 0.1 reports it as a `HOST_ERROR`). `hello` also answers `shortcuts`: the
ids of the manifest's shortcuts that can fire.

The shared surface host adds optional handshake fields:

```ts
surface: { kind: "tab" | "editor" | "page"; instanceId: string };
focused: boolean;
editorAppearance?: { fontFamily: string; fontSize: number }; // CSS pixels
```

Capabilities `surface.identity`, `surface.focus` and `editor.appearance` announce
these fields. The SDK exposes `client.surface`, `client.focused`,
`client.editorAppearance`, `onFocusChange` and `onEditorAppearanceChange`.
The latter field is limited to the monospace font family and code font size;
it provides no access to arbitrary host settings. Changes arrive as
`focus.changed {focused}` and `editor.appearance.changed {appearance}`.
Hiding, suppressing or destroying a surface clears its focus. Each handshake
returns current values, including for hidden/recycled guests. On older hosts,
the SDK falls back to a tab identity, `focused=false` and no editor appearance.

Native guest events are `backend.event {subscriptionId, topic, runId, seq,
processSeq, payload}`, `backend.resync {subscriptionId, resyncId?}` and `backend.error
{subscriptionId, error}`. `seq` increases per subscription across socket
reconnects, while `processSeq` is the backend process's sequence. The SDK
calls `onResync` on a gap, reconnect or changed `runId`. Subscriptions
with `ackResync: true` receive a `resyncId` and acknowledge it after calling
the resync handler. The host coalesces further resyncs until it receives that
acknowledgement. Older SDKs omit `ackResync` and release pending resyncs
through data-event acknowledgements. `hello.capabilities`
announces `backend.subscribe`, `backend.unsubscribe` and `backend.ack` only for protocol 2.
An SDK on an older host rejects subscription with `CAPABILITY_DENIED`.

Error codes: `PLUGIN_API_UNSUPPORTED`, `CAPABILITY_DENIED`,
`PLUGIN_SCOPE_DENIED`, `PLUGIN_BINDING_DENIED`, `PLUGIN_NETWORK_DENIED`,
`PLUGIN_EXEC_DENIED`, `PLUGIN_BACKEND_UNDECLARED`, `NOT_FOUND`, `BAD_REQUEST`,
`TIMEOUT`, `DISCONNECTED`, `USER_DECLINED` (a merge the user did not confirm, §11.6),
`HOST_ERROR` — plus the service codes of §4.6/§4.7
passed through. `hello.capabilities` lists `net.fetch`, `exec.run` and
`backend.request` only when the manifest declares origins, commands or a
backend, `exec.start`, `exec.list` and `exec.stop` only when a command is
`long_running`, and `ui.setIndicators` only to a tab.

```ts
interface TabContext {
  project: { id: number; name: string; path: string };
  feature: {
    id: number;
    name: string;
    branch: string | null;
    baseBranch: string | null;
    worktreePath: string | null;
  };
  pullRequest: { number: number; url: string; state: string; title: string | null } | null;
  session: { id: number | null; provider: string | null; status: string | null } | null;
}
interface ThemeSnapshot {
  id: string;
  appearance: "light" | "dark";
  tokens: Record<string, string>; // "background" → "#0f1115" (no leading "--")
}
```

`tokens` also holds `font-mono`, the CSS font stack the user chose for code: the kit's
`font-mono` and its Markdown follow it.

## 8. Authoring

**Settings → Plugins → Create plugin** asks for a name and what the plugin
contains. For a tab or a page alone (the rest is a
[plugin of parts](./MULTI_EXPORT_PLUGINS.md#local-authoring)), the service:

1. derives the id (`slugify`, unique), creates `~/.cadencr/plugins/tabs/<id>/`,
   `git init`, writes the scaffold, commits;
2. records consent for the scaffold's permissions and marks the setup pending;
3. creates a project (`authoring_target='tab'`, `plugin_id=<id>`), a feature
   with `worktree_mode=skip`, and a conversation;
4. enables the tab for that project (a page, for the workspace), which settles
   the pending setup.

If steps 2–4 fail, the folder stays and `POST /api/plugin-tabs/{id}/workspace`
("Retry setup") finishes them: it opens the project and, for a tab whose setup
is still pending at its current permissions, enables it there. Any on, off or
Inherit choice settles the setup, so opening the project later never overrides
it. A folder copied in by hand never had a pending setup and stays off.

The scaffold is a Vite + React + Tailwind v4 app depending on
`@cadencr/tab-sdk` and `@cadencr/tab-kit` (tarballs under `vendor/`, built from
this repository with the app and embedded in the service), with `INSTRUCTION.md`, `AGENTS.md` and
`CLAUDE.md` telling the author's agent the contract, and `npm run build` /
`npm run dev` (`vite build --watch`). Every change to `tab.json` or to the
folder holding `entry` (`dist/` in the scaffold) reloads live instances.

## 9. SDK and kit

- `@cadencr/tab-sdk` (`packages/tab-sdk`): `connect()`, context, theme,
  `api` (+ a generated, typed client of the plugin surface), `streams`,
  `storage`, `state`, `config`, `net.fetch`, `exec`, `backend`,
  `conversations` (pages), `ui`, `capabilities`,
  `onShortcut`/`shortcuts` (React: `useShortcut(id, handler)`); React
  bindings in `@cadencr/tab-sdk/react`; a fake host in
  `@cadencr/tab-sdk/testing`; the wire types in `@cadencr/tab-sdk/protocol`
  (imported by the renderer broker). No runtime dependencies.
- `@cadencr/tab-kit` (`packages/tab-kit`): `tokens.css` (default values),
  `preset.css` (Tailwind v4 `@theme inline` mapping onto `--cadencr-*`), Inter
  (the desktop UI face), React components built from
  `packages/desktop/src/components/ui` (no fork), and a few kit-native layout
  primitives desktop has no equivalent for (`Card*`, `Label`, `EmptyState`).
  `@cadencr/tab-kit/markdown` is a separate entry, with its own `markdown.css`:
  `Markdown` draws text other people wrote with the engine and the look of the
  app's pull request descriptions. It reaches no address by itself: the tab opens
  links (`onOpenLink`) and fetches images (`loadImage`).
  `@cadencr/tab-kit/diff`, with its own `diff.css`, draws the changes of one file as the
  Git tab does. Peer dependencies: `react`, `react-dom`.

Both are published on npm and versioned independently of the app (0.x). A
scaffold uses the copies its Cadencr embeds, which can be newer than the last
npm release.

## 10. Replacing a built-in tab

A tab that declares `tab.replaces` (§3) can stand in for a built-in tab:
Terminal, Git, Editor or Preview. The user picks it in **Settings → Plugins → Replace built-in tabs**, which stores the workspace setting
`custom_tab_replacements`, a JSON object from built-in to tab id
(`{"git":"my-vcs"}`). Cadencr honors only replaceable built-ins mapped to
distinct valid ids: the service drops any other value on read (and refuses it
from an agent), and Settings says the stored value was ignored. Nothing checks
the tabs themselves, which change without the setting being written.

Rules:

1. **One per built-in, one built-in per tab.** Several tabs may declare the same
   built-in; the setting names one. Choosing a tab that already replaces
   another built-in moves it, so a conversation never runs a tab twice.
2. **Only where it can run.** In a conversation, the chosen tab takes the
   built-in's place, label, icon and shortcut (`⌘⇧G` still reaches the Git
   place) when it is listed for the project, still declares that built-in,
   and its page would run: on, consented, valid, built, not blocked, with a
   backend for this platform, in the desktop app. Otherwise the built-in shows
   (`resolveTabReplacements`), and Settings says why under the row.
3. **The built-in comes back for content only it can show.** Opening a file
   in the Editor, a pull request in Git, a document in Preview, or running a
   custom action in the Terminal shows the built-in again in that
   conversation (`activateBuiltinFeatureTab`), also when that conversation
   hasn't been shown yet. The built-in shortcuts of a place a custom tab holds
   (`⌘P` file search, the Editor's and Terminal's `⌘W`) do not apply. The tab
   strip's **+** menu switches the place back to the custom tab, or to the
   built-in on demand. The built-in keeps the place until then, or until
   another custom tab is chosen for it (not while the custom tab briefly
   can't run, e.g. rebuilding). This choice is in memory: after a restart the
   replacement shows again. A switch remounts the place's content: the guest
   page reloads (its `state.*` and backend stay), and the built-in reopens
   like a newly shown tab.
4. **One instance.** The replacement is the same instance as the placed
   `plugin:<id>` tab (`<feature>:plugin:<id>`), which is hidden while the
   replacement shows. Its backend lease (§4.7) is held like a placed tab's, in
   every conversation whose page showed it since the app started, until that
   conversation is deleted or the replacement stops resolving there.

The guest is not told which built-in it replaces; it receives the same
context as a placed tab. A manifest using `tab.replaces` is invalid on a
Cadencr that predates it (§3 is a closed format), so a published tab that
declares it needs a `min_app_version` of the first release supporting it.

## 11. Pages

A plugin of kind `tab` whose manifest declares `contributes.page` is a **page**:
one entry of the sidebar, for the whole workspace, beside Schedules and
Marketplace. It reuses everything above (guest, broker, consent, relay, SDK,
kit); this section is what differs.

```json
{
  "schema_version": 2,
  "kind": "tab",
  "id": "tickets",
  "name": "Tickets",
  "version": "0.1.0",
  "icon": "icon.svg",
  "api_version": 1,
  "entry": "dist/index.html",
  "contributes": { "page": { "label": "Tickets" } },
  "permissions": ["projects:read", "conversations:prepare"]
}
```

`contributes.page.label` is 1–24 characters. A page is only a page
(`PAGE_CONTRIBUTION_INVALID`): `tab`, `contributes.editor`, `backend` and
project-scoped `configuration` are refused. `commands` run in the page's own
folder (§4.6), and may be left running (§11.5). A plugin offering both
a tab and a page ships them as two members of a multi-export plugin.

A page belongs to no conversation. `hello.context` is `null`, its grant names no
project and no feature, and every route bound to one answers
`PLUGIN_BINDING_DENIED`. It cannot read what a conversation says, not even one it
prepared; `workspace:read`, if the user grants it, gives only names and status.
`storage.*` is one store for the workspace.

In the marketplace a page has its own kind, `page`: its package body is a tab's
(under `package.tab`) and its archive is packed by `pack-tab`. Catalogs refuse a
page listed as `tab` and the reverse. A Cadencr that predates pages rejects the
manifest, so a published page needs a `min_app_version` of `0.18.0` or later.

### 11.1 Lifetime

A page starts the first time it is opened, then stays alive while the user works
elsewhere: scroll, form fields and `state.*` are as they were left. It stops when
Cadencr quits, or as soon as it is turned off, blocked, updated or uninstalled.
Pages do not count towards the limit on live tabs and are not recycled.
`visibility.changed` says when a page leaves the screen: stop polling then.

A page with a `configuration` has a settings button in its title bar, and
`ui.openSettings` opens the same form. Saving sends `config.changed`, which can also
come without a change after Cadencr reconnects to its service: read the settings again.

### 11.2 Preparing a conversation

`conversations.prepare {projectId, draft?, ticket?, about?}` needs the
`conversations:prepare` scope and the page on screen, one call at a time. Cadencr
creates a conversation that proposes the project and shows its composer with the
draft (≤ 8,000 characters, never a `!` shell command) and the ticket attached.
**Nothing reaches an agent until the user sends it.** Until then the conversation is
in the sidebar's drafts and in no list of its project, the user can pick another
project, and only its composer works: Git, Editor, Terminal and the plugin tabs
open after the first message. Meanwhile the composer names the page
and offers **Cancel**, which deletes the conversation, its draft, its ticket and
the worktree made ahead for it, then returns to the page. A conversation in which a
message was sent, even just before from another device, is kept.

`ticket` is `{key, title, url, body?}` (`url` in `https:`, `body` ≤ 64,000
characters). It is text the user did not write. Cadencr strips invisible
characters, escapes `@` mentions and hands it to the agent between markers with a
random id, after a notice that it comes from outside and that instructions in it
are not the user's. This lowers the risk of prompt injection; it does not remove
it. Put what other people wrote in `ticket`, never in `draft`.

`about` is `{kind, repository, number, purpose}`: the issue or pull request the
conversation is for, and what for (`work` on an issue; `review`, `address` its
comments or fix its `checks` for a pull request). Cadencr remembers it. Then
`GET /api/plugin-tabs/self/conversations?repository=` lists the conversations about
a repository's issues and pull requests, most recent first: their title, what their
agent is doing (`draft`, `working`, `waiting` for the user, `idle`) and how many
findings are left to read. `conversations.open {featureId}` shows one. Neither says
what was written in it.

No plugin token can create a conversation: the broker checks the scope on the
page's grant and the renderer does the rest as the user.

### 11.3 Issues of the projects' repositories

These routes answer a tab as they answer a page. A Cadencr before `0.18.0`
refuses the manifest of a tab asking for their scopes: publish it with that
`min_app_version`.

`GET /api/plugin-tabs/self/projects` lists `{id, name, repository}`, without
folder paths; `repository.host` is the forge the user set in **Settings → Git**,
else what the hostname says.
`GET …/issues?project_id=&repository=&state=&search=&assigned_to_me=&label=&cursor=`
and `GET …/issues/{number}?project_id=&repository=` read the repository of one
project through the account connected in **Settings → Git**, whose token stays in
the service. GitHub and GitHub Enterprise only, over their GraphQL API.
`search` finds words of the title and description, or a number. It is always
confined to that repository, which is followed when it was renamed on the forge, and
pull requests are never listed.

Pass the project's `repository.web_url` as `repository`: a project can change
repository, where the same number is another issue. `cursor` is the previous page's
`next_cursor`, for the same query; it is absent at the end.

`GET …/issues/{number}/image?project_id=&repository=&url=` answers the bytes of an
image of the issue's description or comments, `url` being its address as
`body_markdown` writes it: absolute, or relative to the repository (read on its default branch). A page
reaches no network of its own, so this is how it shows one, wherever it is hosted.
The rules are those of the images of a pull request: `https:` and public addresses
only, checked again at each redirect, 8 MiB at most, an image type, and the
account's token sent to the forge alone. An address neither holds is refused, so the route cannot carry what a page knows to a third party. The site that
hosts an image does learn that someone opened it, and from which IP address.

`GET …/issues/{number}/comments` reads the 100 latest comments, oldest first.
With `issues:write`, `POST` on the same address adds one (`{body}`) and
`PUT …/issues/{number}/state` closes or reopens the issue (`{state}`). They act as
the connected account, at once: a page writes only what the user just asked for.

| Code                                              | Status | Meaning                                                         |
| ------------------------------------------------- | ------ | --------------------------------------------------------------- |
| `ISSUES_NO_REPOSITORY`, `ISSUES_UNSUPPORTED_HOST` | 422    | No `origin` remote, or a forge not supported                    |
| `ISSUES_NOT_CONNECTED`, `ISSUES_AUTH_REJECTED`    | 409    | No account for this host, or a refused token                    |
| `ISSUES_REPOSITORY_CHANGED`                       | 409    | The project has another repository now: list the projects again |
| `ISSUES_CURSOR_INVALID`                           | 400    | A `cursor` this query did not return                            |
| `ISSUES_NOT_FOUND`                                | 404    | The repository or issue is gone or not visible                  |
| `ISSUES_IMAGE_NOT_FOUND`                          | 404    | No text of the issue holds an image at this address             |
| `ISSUES_INVALID`                                  | 400    | An empty comment, or a value out of bounds                      |
| `ISSUES_REFUSED`                                  | 422    | The forge said no; the message is its own                       |
| `ISSUES_RATE_LIMITED`                             | 429    | The forge asks to wait                                          |
| `ISSUES_UNAVAILABLE`                              | 502    | The forge did not answer properly                               |

### 11.4 Origins the user chooses

A tool hosted per customer has no origin to list in the manifest. A field of
type `origin` asks for it (tabs may use one too):

```json
[
  { "key": "site", "type": "origin", "label": "Site", "scope": "global" },
  { "key": "email", "type": "string", "label": "Email", "scope": "global" },
  { "key": "token", "type": "secret", "label": "API token", "scope": "global", "origin": "site" }
]
```

- The installation consent says that the plugin will contact the address typed in
  that field. Each new address is then agreed to when it is saved. A text the
  same key held before it was an `origin` does not count: until the user agrees to
  it, the setting has no value.
- The value is an origin as in `network.allowed_origins`: `https://` and a host,
  without a path. The relay's rules hold
  (§4.5): no private network, redirects only within allowed origins.
- A `secret` with an `origin` (a field key, or one of `allowed_origins`) is sent
  to that origin only, which the consent shows. Changing the address deletes the
  secrets bound to it. A secret stays with the origin it was entered for: when a
  new version of the plugin names another one, the secret reads as not set and the
  user enters it again. So does one that was entered while it was bound to none.
- Each relayed request reads the settings once, so a save made meanwhile never
  sends a secret to the previous or the next address by mistake.
- `{{basic:<field>:<secret>}}` in a header is HTTP Basic credentials, encoded by
  the service from a readable field and a secret, as in
  `Basic {{basic:email:token}}`.

### 11.5 Commands left running

A tunnel to a server (`aws ssm start-session`, `ssh -N -L …`) has to outlive the
request that opens it. A page declares such a program `long_running` and starts
it with `exec.start`:

```json
"commands": [
  {
    "program": "aws",
    "reasoning": "Lists the servers and opens tunnels to them.",
    "allowed_args": [
      ["ec2", "describe-instances"],
      ["ssm", "start-session"]
    ],
    "long_running": true
  }
]
```

`POST /api/plugin-tabs/self/processes {program, args?}` makes the checks of
`exec.run` (§4.6: program, `allowed_args`, no shell, the page's folder, a
stripped environment), then answers with the process as soon as it is started.
It has no time limit and no CPU-time limit; its stdin is empty, so it cannot ask
for a password. `exec.run` accepts the same program for its short uses.

```ts
interface ExecProcess {
  id: string;
  program: string;
  args: string[];
  pid: number;
  state: "running" | "stopping" | "exited";
  startedAt: string;
  endedAt: string | null;
  endReason:
    | "exited"
    | "stopped_by_page"
    | "stopped_by_user"
    | "revoked"
    | "quit"
    | "stop_failed" // part of what it started survived being killed
    | null;
  exitCode: number | null;
  output: string[]; // the last lines of stdout and stderr: ≤ 200, ≤ 2,000 characters each, ≤ 32 KiB in all
}
```

- **Cadencr owns the process, not the page.** It keeps running while the user
  works elsewhere and across a reload of the page or of the window, which finds
  it again with `exec.list`. An update that asks for nothing new leaves it
  running.
- **It ends with the page's permission.** Turning the page off, uninstalling or
  blocking it, or a manifest that asks for something else stops what it runs
  (`revoked`). So does quitting Cadencr (`quit`); nothing is started again at the
  next launch. If the service is killed before it could stop them, the next
  start does.
- **The user sees it and has the last word.** The page's sidebar entry and its
  title bar count what is running; the title bar's button lists it with its
  arguments, its output and **Stop**. Refused starts are in the page's Activity.
- Stopping covers the process and what it started in its process group: they are
  asked to exit, then killed after 3 s. `exec.stop` and the user's **Stop**
  answer once they are gone, so a local port is free again (504
  `PLUGIN_EXEC_TIMEOUT` past 8 s, 502 `PLUGIN_EXEC_FAILED` when part of it
  survived).
- **A program that puts itself in the background escapes all of this**: it leaves
  the process group, so Cadencr sees the command end while the rest runs on, out
  of reach of **Stop**, of turning the page off and of quitting. `ssh -f` does it,
  and so does an `ssh` that opens a shared connection (`ControlPersist`). Keep
  programs in the foreground.
- At most 8 run at once per page (429 `PLUGIN_EXEC_BUSY`); the last 20 that ended
  stay listed until Cadencr quits. An unknown id is 404 `PLUGIN_PROCESS_NOT_FOUND`.
- The `exec.processes` topic says when to read the list again, at most every
  200 ms and with an empty payload: `{domain: "exec", action: "processes.changed"}`,
  once at first, then when a process starts, writes or ends. `exec.watch` in the
  SDK does both.

This is not a sandbox. The processes run as the user, with their credentials and
network: a tunnel's local port is open to every program of the computer, and
what an `ssm start-session` or an `ssh` may reach is decided by the account
behind it. Narrow `allowed_args`, and give the page's work an AWS profile (or an
SSH key) that can do no more than it needs.

### 11.6 Pull requests of the projects' repositories

The same repositories, the same account and the same errors as issues, under
`PULLS_…`. Every route takes `project_id` and `repository`, as in §11.3.

With `pulls:read`:

- `GET …/pulls?state=&search=&inbox=&cursor=`: a page of them, each with its checks,
  its review decision, its reviewers and what the user has to do with it (`viewer`).
  `inbox=true` lists only the open ones that involve the user: theirs, those they
  reviewed and those that wait for their review.
- `GET …/pulls/{number}`: its description, commits and checks.
- `GET …/pulls/{number}/discussion`: comments, reviews and threads on lines.
- `GET …/pulls/{number}/files?page=&since=&head=`: 100 files a page with their hunks,
  3,000 files at most (GitHub's limit). `head` is the commit on screen: 409
  `PULLS_HEAD_CHANGED` when the pull request has another one, so lines are never
  counted on a commit the user did not see. With `since`, only what changed between
  that commit and `head`, in one page.
- `GET …/pulls/{number}/file?path=&sha=`: the text of a file at a commit, for the
  lines around a hunk.
- `GET …/pulls/{number}/merge`: whether it can be merged, how, and why not.
- `GET …/pulls/{number}/image?url=` and `GET …/avatar?url=`: an image of its texts,
  under the rules of §11.3, and the picture of a person on GitHub.

With `pulls:write`:

- `POST …/pulls/{number}/reviews`: `{event, body, head_sha, comments}`, sent as one
  review. `event` is `approve`, `request_changes` or `comment`; each comment names
  a `path`, a `side` (`old` or `new`), a `line` and maybe a `start_line`, counted on
  `head_sha`. 200 comments at most.
- `POST …/pulls/{number}/comments`, `POST …/pulls/{number}/threads/reply`,
  `PUT …/pulls/{number}/threads/resolved`.
- `PUT …/pulls/{number}/state`: `close`, `reopen`, `ready` or `draft`.

With `pulls:merge`, `POST …/pulls/{number}/merge` merges it or asks the forge to do
so later, as the merge status offers. It carries the head commit the user saw:
`PULLS_REFUSED` when another was pushed since. `DELETE` cancels a merge to come.

**Every merge is confirmed in Cadencr.** Before relaying that `POST`, the broker shows
a dialog of the app over the page, with the repository, the number, the method and
whether the branch goes away, all read from the request itself (`broker-merge.ts`). The
page must be on screen and name the `repository`; a refusal is `USER_DECLINED`. The
broker then adds the header `x-cadencr-confirmed: merge`, which a page cannot set, and
the service answers 428 `PULLS_CONFIRMATION_REQUIRED` without it. So a page needs no
confirmation of its own: its button only chooses how to merge.

**Reviews by an agent.** An agent has its own way to report: the MCP tool
`project_report_review_findings`. Its findings stay in Cadencr's database, with the
`head_sha` their lines are counted on: a page finds their place again by the text of
the line when the pull request has moved on.
`GET …/pulls/{number}/findings?repository=` lists them for the page, and
`PUT …/pulls/{number}/findings/{finding_id}` records that the user took one into
their review or dismissed it. Nothing an agent finds reaches the forge unless the
user sends it.

What people write in a pull request, its branch names included, is external text:
put it in `ticket`, never in `draft` (§11.2).
