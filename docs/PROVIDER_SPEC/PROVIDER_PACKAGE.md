# Cadencr code-backed provider package contract

- **Contract version:** `acp-config-options-v1` + `acp-v1`
- **Reference SDK:** `packages/provider-plugin-sdk-rs/`
- **Connectors in this repository:** `plugins/providers/cursor/`, `plugins/providers/antigravity/`
- **Publication and in-app installation:** [Marketplace](../MARKETPLACE_V1.md)

## Why providers require code

ACP v1 intentionally exposes models and other session configuration only after
`session/new`. Cadencr does not allow a user to start a session before choosing
from a verified model list. A descriptor therefore cannot turn an arbitrary ACP
process into a provider by itself.

A provider package must include executable code that owns both mappings:

1. provider-native model discovery and parsing into the ACP v1 configuration
   shape Cadencr understands before a session exists;
2. provider-native runtime adaptation into ACP v1 for the live session.

The host remains provider-neutral. Provider-specific CLI flags, RPC calls,
model identifiers, aliases, and parsing stay in the package executable.

## Provider account configuration

Provider-account authentication is wholly outside Cadencr. Before installing or
running a connector, the user configures and authenticates the provider's native
CLI using that provider's own commands and credential storage. Cadencr does not:

- collect, store, copy, broker, or render provider credentials;
- invoke ACP authentication methods for generic installed/marketplace connectors;
- admit or reject a package based on an advertised authentication method;
- put credentials or provider-account authentication policy in the package,
  descriptor, argument vector, or environment.

The connector's `README.md` may document the native prerequisite command, and
`models` or `run` must return an actionable error when native configuration is
missing. Cadencr's own loopback API token and package/index signature and
checksum verification are independent host-security mechanisms and remain
required.

## Required executable interface

Cadencr invokes the installed executable directly, never through a shell.
Descriptor arguments are appended after the reserved command arguments.

| Command                                                                                | Purpose                                 | Required result                       |
| -------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------- |
| `models --format acp-config-options-v1 --cwd <absolute-path> [provider-args...]`       | Discover models before session creation | One JSON array on `stdout`; exit `0`  |
| `run --protocol acp-v1 [provider-args...]`                                             | Start the live agent                    | ACP v1 JSON-RPC over `stdin`/`stdout` |
| `version`                                                                              | Report package implementation version   | One version string on `stdout`        |
| `updates --format cadencr-updates-v1` _(optional)_                                     | Report installed and available versions | One JSON object on `stdout`; exit `0` |
| `update [--version <version>]` _(optional)_                                            | Upgrade the provider                    | Exit `0` on success                   |
| `host-integration --format cadencr-host-integration-v1` _(optional)_                   | Declare host conventions                | One JSON object on `stdout`; exit `0` |
| `slash-commands --format cadencr-slash-commands-v1 --cwd <absolute-path>` _(optional)_ | List the `/` commands for a directory   | One JSON array on `stdout`; exit `0`  |
| `quota --format cadencr-quota-v1` _(optional)_                                         | Report the account's usage limits       | One JSON object on `stdout`; exit `0` |
| `conversations list\|read --format cadencr-conversations-v1 …` _(optional)_            | Read the conversations the agent saved  | JSON on `stdout`; exit `0`            |

Diagnostics belong on `stderr`. The `models` command must not write logs,
progress, or banners to `stdout`.

### Passive model discovery

For automatic `models` reads (startup, catalog, workspace controls and
draft selection), the host sets `CADENCR_PASSIVE_DISCOVERY=1` on the connector.
A connector can return the SDK's `deferred_model_option()` with its local
controls. Its single model id `__cadencr_provider_default__` stands for the
account default. Other connectors can keep returning their regular catalog.

The host only reads cached account models on passive requests, even after
expiry. **Load models…** (`GET /api/agent-catalog?load_models=<provider-id>`)
or runtime launch can request the regular `models` response without the
flag. Before ACP startup the host resolves the placeholder and validates the
selection against that catalog. To defer the native CLI, also leave
`prewarm` disabled, declare `manualUpdateChecks`, and keep metadata and
slash command listings local. Older hosts may omit the passive flag.

### Resource limits

| Limit               | Host behavior                                               |
| ------------------- | ----------------------------------------------------------- |
| `models` duration   | Terminated after 10 seconds                                 |
| `stdout`            | Rejected above 1 MiB                                        |
| `stderr`            | Drained and bounded; contents are never returned by the API |
| Shell interpolation | Forbidden                                                   |

## Optional update commands

A connector usually wraps a native CLI it does not ship. The connector knows
how that CLI was installed and where its releases are published, so it — not
Cadencr — reports versions and performs upgrades. Cadencr renders the report in
Settings → Providers → **Versions & updates**, toasts each newly detected
version once, and runs `update` on request. Built-in providers implement the
same host interface natively (`packages/agents/src/updates/`).

`updates --format cadencr-updates-v1` prints one JSON object:

```json
{
  "supported": true,
  "current_version": "1.4.0",
  "latest_version": "1.5.0",
  "available_versions": ["1.5.0", "1.4.1"],
  "supports_target_version": true
}
```

| Field                     | Rule                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `supported`               | `false` means updates are not managed by this connector; every other field is then ignored.          |
| `current_version`         | Installed version, or `null` when the native CLI is missing ("Not installed").                       |
| `latest_version`          | Newest installable version. An update is offered whenever it differs from `current_version`.         |
| `available_versions`      | Newest first, at most 100. `latest_version` is prepended when missing.                               |
| `supports_target_version` | Whether `update --version <v>` accepts every listed entry. Requests are validated against this list. |

Version strings are opaque: trimmed, at most 64 characters, no control
characters. The command runs with the same direct-exec, process-policy, and
1 MiB output bounds as `models`, with a 20-second timeout. An invalid report,
or a non-zero exit that prints `{"message": "..."}`, is shown as a failed check
with that message. A non-zero exit without that message is read as a connector
that predates these optional commands: "Updates not managed".

`update [--version <version>]` installs the requested version (or the latest).
`stdin` is closed, so it must never prompt; it is bounded to 10 minutes. It
may print `{"message": "..."}` — a short summary on success, or the actionable
reason on a non-zero exit. `stderr` is never surfaced because it may contain
credentials. After `update` exits, Cadencr re-runs `updates` and reports the
version transition.

The reference SDK exposes both through optional `CadencrProvider::updates` /
`CadencrProvider::update` methods; their defaults report "not supported".
Updating the native CLI never touches the immutable managed package payload.

## `models` output

On failure the connector exits non-zero. It can write `{"code":"CLI_NOT_FOUND"}`
or `{"code":"AUTHENTICATION_REQUIRED"}` to stdout to request a host-provided
installation or sign-in hint. Cadencr displays these hints during marketplace
conformance and catalog discovery. Diagnostic text stays on stderr.

The output is a JSON array of ACP v1 `SessionConfigOption` objects. It must
contain a non-empty `select` option whose `category` is `model`.

```json
[
  {
    "id": "model",
    "name": "Model",
    "description": "Select the model before starting the session",
    "category": "model",
    "type": "select",
    "currentValue": "anthropic/claude-opus-4-1",
    "options": [
      {
        "value": "anthropic/claude-opus-4-1",
        "name": "Anthropic: Claude Opus 4.1",
        "description": "200000 token context window",
        "_meta": {
          "cadencr": {
            "supportsEffort": true,
            "supportedEffortLevels": ["low", "medium", "high"],
            "defaultEffortLevel": "medium",
            "supportsAdaptiveThinking": false,
            "supportsFastMode": false,
            "supportsAutoMode": false
          }
        }
      }
    ]
  }
]
```

### Validation rules

- `options` must contain at least one model.
- Every `value` is an opaque provider-owned model ID. IDs must be non-empty,
  trimmed, and unique.
- `currentValue` is the provider's default and must name one returned option.
- The option `id` is also provider-owned. The live ACP session must advertise
  the same selector ID.
- Grouped and ungrouped ACP select choices are accepted.
- Descriptors still cannot declare model data.
- `_meta.cadencr` is optional host presentation metadata. Unknown or invalid
  values are rejected rather than guessed.

### Approvals for attached MCP tools

For an ordinary MCP tool approval, a connector can set
`params._meta.cadencr.attachedMcpApproval` to the exact canonical
`toolCall.name` (for example, `mcp__cadencr-workspace__workspace_list_projects`).
Set it only after identifying the server attached to this session and ruling out
a conflicting native registration. Strip any incoming value before forwarding
a native request. Keep the field absent for questions and native safety-policy
requests. The Rust SDK provides `meta::set_attached_mcp_approval`.

In Auto or Auto Review, Cadencr can select the offered `allow_once` option for
known tools from its own connected servers. The provider handles
`browser_evaluate`, `browser_open_external_url`, and `project_respond_gate`
under its regular approval policy.

### Mode and access-mode selectors

Besides the mandatory model selector, the array may carry two optional ACP
`select` options that Cadencr maps onto its own composer controls. Both are
plain ACP options; the mapping lives in `_meta.cadencr` on each select value.

- **Mode selector** — the first option with `"category": "mode"`. A value may
  carry `_meta.cadencr.permissionMode`, one of the host wire ids `default`,
  `acceptEdits`, `plan`, `ask`, `auto`, `bypassPermissions`, `dontAsk`.
  A value can also declare `_meta.cadencr.modeAccent` as `blue`, `green`,
  `yellow`, or `violet`. Cadencr renders this through its theme palette.
  Missing or unknown accents fall back to the host mode's default color.
- **Access-mode selector** — the first option whose option-level
  `_meta.cadencr.role` is `"access_mode"` (its ACP `category` is free). A value
  may carry `_meta.cadencr.accessMode`, one of `default`, `fullAccess`,
  `autoReview`.

```json
{
  "id": "mode",
  "name": "Mode",
  "category": "mode",
  "type": "select",
  "currentValue": "agent",
  "options": [
    {
      "value": "agent",
      "name": "Agent",
      "_meta": { "cadencr": { "permissionMode": "default" } }
    },
    {
      "value": "plan",
      "name": "Plan",
      "description": "Read-only planning",
      "_meta": { "cadencr": { "permissionMode": "plan" } }
    },
    { "value": "debug", "name": "Debug" }
  ]
}
```

Rules:

- Values without a mapping (`debug` above) are not shown by the host, and a
  mapping onto an id this host does not know is ignored, so a newer connector
  can map future host ids without breaking older hosts. When two values map
  onto the same host id, the first wins.
- Value order is the composer's cycle order (Shift+Tab). The first mapped mode
  value is the provider's **primary edit mode**: the mode a session starts in
  after a provider switch and the target after an approved `ExitPlanMode` plan.
- A selector that carries mappings must be a `select` option; anything else
  rejects the `models` output.
- Unlike model metadata, unknown keys inside these `_meta.cadencr` objects are
  ignored rather than rejected.
- The host's catalog lists the mapped values as `modes` /
  `access_modes` (`{id: <host id>, label: <value name>, description}`), and its
  permission-mode gate accepts exactly the listed modes for the provider. Entries
  in `modes` can also include the optional theme `accent`. How a
  mapped value is applied to a live session is specified in
  [`INSTALLED_ACP_PROVIDERS.md`](./INSTALLED_ACP_PROVIDERS.md#host-conventions-for-modes-and-access-modes).

`ModelCatalogEntry` is a Cadencr view of this ACP data, not a second package
schema. This keeps the pre-session contract close to ACP and makes an ACP-native
provider mapping small.

## Host integration command

`host-integration --format cadencr-host-integration-v1` is optional. It
declares host conventions that ACP v1 has no message for. It prints one JSON
object on `stdout`; every field is optional and unknown fields are ignored:

```json
{
  "compactCommand": "compress",
  "worktreeConfigPaths": [".cursor/rules", ".cursor/commands", ".cursor/mcp.json"],
  "resumeCommand": { "program": "agent", "args": ["--resume", "{session_id}"] },
  "excludeLauncherPorts": true,
  "prewarm": true
}
```

| Field                  | Rule                                                                                                                                                                                                                                                                                                                                                                                     | Host use                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `compactCommand`       | Slash-command name without `/`: 1-64 characters of `[A-Za-z0-9._:-]`.                                                                                                                                                                                                                                                                                                                    | `/compact` becomes a host action: the live session receives `session/prompt` with text `/<compactCommand>`, marked as a manual compaction.                                                                                                                                                                                                                                        |
| `worktreeConfigPaths`  | At most 32 entries; each 1-256 bytes, relative, already normalized (`a/b`; never `./a`, `a//b`, `a/`, `..`, a root or a drive prefix), `/` separators, no control characters.                                                                                                                                                                                                            | Copied from the project into every new worktree when present and not already there.                                                                                                                                                                                                                                                                                               |
| `resumeCommand`        | `program`: bare executable name, 1-64 characters of `[A-Za-z0-9._-]` (no path separators). `args`: at most 16 entries of at most 256 bytes; `{session_id}` is the only placeholder.                                                                                                                                                                                                      | "Resume in terminal": the desktop quotes each element itself and substitutes the session id. Never interpreted by a shell on the host side.                                                                                                                                                                                                                                       |
| `excludeLauncherPorts` | Boolean, defaults to `false`. Set it when the connector and its immediate children are dedicated to runtime infrastructure.                                                                                                                                                                                                                                                              | Hides listeners owned by the connector and its immediate children. Deeper descendants retain normal attribution.                                                                                                                                                                                                                                                                  |
| `manualUpdateChecks`   | Boolean, defaults to `false`.                                                                                                                                                                                                                                                                                                                                                            | Skip periodic `updates` calls. Explicit checks and updates remain available.                                                                                                                                                                                                                                                                                                      |
| `conversationHistory`  | Boolean, defaults to `false`. Set it when the package implements [`conversations`](#conversations-command).                                                                                                                                                                                                                                                                              | Conversation import uses that command.                                                                                                                                                                                                                                                                                                                                            |
| `prewarm`              | Boolean, defaults to `false`. Set it only when a session opened with `session/new` and closed without any `session/prompt` leaves nothing in the native agent's history, if need be because the connector removes it before it answers `session/close`. The host waits 1 s for that answer, then stops the connector; a session open when the host process dies gets no `session/close`. | While a new, empty conversation is open, the host may spawn the connector and open its session before the first prompt; it sends no prompt until the user does, and closes the session unused after three minutes or when the spawn settings change. A first prompt with no such session also starts the connector this way while its checkpoint is taken, then sends the prompt. |

The command runs with the same direct-exec, process-policy, 1 MiB output
bounds as `models`, with a 10-second timeout, from the user's home directory.
The host runs it once per installation for the life of the process (and again
after a successful connector `update`), at startup in the background and
before the first catalog read or spawn that needs it.

Listening ports opened by one-shot provider commands such as `models`
are excluded from conversation port badges, including when the command
runs inside a conversation worktree.

- **Invalid output** (not an object, or any field breaking its rule) rejects
  the whole declaration: the provider runs without host integration and the
  reason is recorded as `host_integration_issue` on
  `GET /api/agents/installed-providers`.
- **A non-zero exit** is read as a package built before this command existed
  ("no host integration"). It is recorded as a diagnostic on the same field and
  is not an error for the catalog: the provider stays available.

Built-in providers expose the same facts natively in the catalog
(`compact_action`, `resume_command`).

## Slash-commands command

`slash-commands --format cadencr-slash-commands-v1 --cwd <absolute-path>` is
optional. It lists the commands and skills the native agent accepts as `/name`
in a prompt for one working directory, so the composer's `/` menu is filled
before an ACP session exists. Once a session runs, the agent's own
`available_commands_update` is the live catalog; the command should print the
same list for the same directory. It prints one JSON array on `stdout`:

```json
[
  { "name": "review", "description": "Review the current changes" },
  { "name": "deploy", "description": "Deploy (project skill)", "kind": "skill" }
]
```

| Field         | Rule                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `name`        | Required. 1-128 characters, no leading `/`, no whitespace or control characters; unique within the list.         |
| `description` | Optional. At most 4096 characters; newlines and tabs are the only control characters allowed.                    |
| `kind`        | Optional. `"command"` (default) or `"skill"`; the menu groups entries by kind. Any other value rejects the list. |

At most 1000 entries; an empty array means "no commands here". Unknown entry
keys are ignored. The command runs like `models`: direct exec, the same
process policy and 1 MiB output bound, a 10-second timeout, and the
conversation's directory both as `--cwd` and as the process working
directory (the explicit argument mirrors `models`, so a package never has to
trust its inherited cwd). It must not prompt (stdin is closed) and should not
start a live agent session. When a valid catalog exceeds the output bound, the
Rust SDK shortens long descriptions to keep every command in the menu.

- **A valid list** is cached per directory for 30 seconds (at most 16
  directories per installation). The cache entry is dropped when a live
  session for that directory sends `available_commands_update`, and every
  entry is dropped after a successful connector `update`.
- **A failure the package reports** — a non-zero exit with
  `{"message": "..."}` on `stdout`, the same convention as `updates` — and
  **output that breaks a rule** (which rejects the whole list) are errors: the
  `/` menu shows them, next to the host's own commands. A failure is cached
  for 5 seconds, so a reopened menu does not re-run a failing package at once.
- **A crash** — killed by a signal, or a Rust panic (exit code 101) — is an
  error too, never read as "unsupported".
- **Any other non-zero exit** is read as a package built before this command
  existed and cached like an empty list; it is not an error.

Whatever the package prints, the host also keeps, per directory, the last
`available_commands_update` a live session sent there (in memory, at most 64
directories). Its entries that the package did not list — commands only the
agent's backend knows, or everything for a package without the command — are
appended after the package's list, so community packages without
`slash-commands` still get a pre-session menu after their first session. In
a live session, `available_commands_update` replaces the provider entries.
Host commands and CadencR orchestration skills keep their names and precedence. An
`availableCommands` entry may carry `_meta.cadencr.kind: "skill"` (SDK:
`meta::slash_command_kind_meta`) so live entries group like listed ones.

## Quota command

`quota --format cadencr-quota-v1` is optional. It reports how full each usage
limit of the native agent's account is and when it resets. The host runs it
with or without a session, so it must not send a prompt or consume usage. It
prints one JSON object on `stdout`:

```json
{
  "supported": true,
  "quota": {
    "plan": "Pro",
    "windows": [
      {
        "id": "gemini-weekly",
        "scope": "Gemini Models",
        "model_keys": ["gemini"],
        "duration_minutes": 10080,
        "used_percent": 42.5,
        "resets_at": 1798000000,
        "reached": false
      }
    ],
    "credits": { "available": false, "unlimited": false, "balance": null }
  }
}
```

`{"supported": false}` means the native agent offers no way to read its limits;
`{"supported": true, "quota": null}` means this account has none (pay as you
go, an API key). Both are shown as such, never as "0% used".

| Field              | Rule                                                                                                                                                         |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `plan`             | Optional plan name, shown as sent.                                                                                                                           |
| `windows`          | Required, at most 32. An empty list means the agent answered and listed no limit.                                                                            |
| `id`               | Required and unique. Stable for the account: a later update names the window it changes.                                                                     |
| `scope`            | Optional: the models the window covers, when not all of them.                                                                                                |
| `model_keys`       | At most 32. What the ids of the models behind `scope` contain (compared without case): the host counts the window only in conversations on those models.     |
| `duration_minutes` | Optional. Names the window: `300` reads "5-hour limit", `10080` "Weekly limit".                                                                              |
| `used_percent`     | Optional, 0 or more (over 100 is shown as 100). **Leave it out when the agent did not report it**: missing reads as unknown, `0` as nothing used.            |
| `resets_at`        | Optional, Unix seconds (2000 to 2100). Without it the host cannot offer to resume a conversation the limit stopped.                                          |
| `reached`          | Optional, defaults to `false`. The agent refuses work counted in this window until it resets.                                                                |
| `credits`          | Optional paid usage beyond the windows. `available` or `unlimited`: work goes on once a window is full. `balance` is shown as sent, in the agent's own unit. |

Texts are 1-80 printable characters. Unknown fields are ignored; breaking a rule
rejects the whole report.

The command runs like `updates`: direct exec, 1 MiB output bound, 20-second
timeout, from the user's home directory, with `stdin` closed. The host keeps the
last reading in memory. It reads again when a viewer asks and the reading is over
five minutes old, after a turn once it is over two minutes old, right after a turn
that failed, and when a window resets.

- **A failure the package reports** (a non-zero exit with `{"message": "..."}`),
  a crash, a timeout and a rejected report are errors: the interface shows them
  next to the last figures. The host tries again after 30 seconds at the
  earliest.
- **Any other non-zero exit** is read as a package built before this command
  existed: "unavailable", not an error.

### Limits during a session

A connector that learns of a change while a session runs can send it at once in
a `session_info_update`, under `update._meta.cadencr.quota`, in the shape of the
`quota` object above (Rust SDK: `meta::quota_meta`). Send the windows that
changed: a window left out, or a field left empty, keeps its last value. The
update never enters the transcript, and a session whose connector does not
implement the command can still send it.

### A turn that ends on a limit

When a turn fails and a window that counts for its model is `reached`, not
covered by credits and has a future `resets_at`, the host offers the user to
resume the conversation after that reset. A connector only has to end the
prompt with an error and report the window. Nothing resumes without the user's
answer.

## Conversations command

`conversations` is optional. It gives CadencR the conversations the native agent
saved on this machine, so the user can import them into a project and continue
them. A package that implements it declares `conversationHistory: true` in
[`host-integration`](#host-integration-command). It never sends a prompt, never
changes what the agent saved, and needs no signed-in account.

A package without the command may still support import through
[standard ACP](#import-without-the-command). One with neither stays listed on the
import screen, disabled, with the reason.

### `conversations list`

`conversations list --format cadencr-conversations-v1 --cwd <absolute-path>
[--cwd <absolute-path>...]` prints one JSON array: the top-level conversations
that ran in one of these folders, without sub-agents, and without reading whole
transcripts. No conversation is `[]`, never an error.

```json
[
  {
    "session_id": "0b9f41",
    "cwd": "/Users/me/app",
    "title": "Fix the login page",
    "model": "example-large",
    "branch": "main",
    "started_at": "2026-12-01T09:00:00Z",
    "updated_at": "2026-12-01T11:00:00Z"
  }
]
```

| Field                      | Rule                                                                                                                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session_id`               | Required and unique: the ACP `sessionId` that resumes the conversation. 1-512 bytes, trimmed, no control characters.                                     |
| `cwd`                      | Required: the folder the conversation ran in. It must be one of the requested folders, itself or through a symbolic link. A subfolder is another folder. |
| `title`                    | Optional. The host puts it on one line and keeps its first 500 characters.                                                                               |
| `model`, `branch`          | Optional, 1-256 bytes, no control characters.                                                                                                            |
| `started_at`, `updated_at` | Optional RFC 3339 dates; `updated_at` is the last activity.                                                                                              |

`model` must be an id of the connector's catalog, because the next prompt uses
it. Leave it out when the CLI records another name: the conversation then
continues on the connector's default model.

### `conversations read`

`conversations read --format cadencr-conversations-v1 --cwd <absolute-path>
--session <session_id>` prints one message per line, oldest first. An unknown
conversation, or one that ran in another folder, prints only `{"not_found":true}`
and exits `0`. A conversation without any message prints nothing.

```json
{"role":"user","kind":"text","content":"Fix the login page","created_at":"2026-12-01T09:00:00Z"}
{"role":"assistant","kind":"tool_use","content":"{\"path\":\"login.ts\"}","tool_name":"Read","tool_use_id":"call-1"}
{"role":"user","kind":"tool_result","content":"export …","tool_use_id":"call-1"}
```

| Field         | Rule                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `role`        | Required: `user` or `assistant`.                                                                                        |
| `kind`        | Required: `text`, `thinking`, `tool_use` or `tool_result`. `thinking` and `tool_use` belong to the assistant.           |
| `content`     | Required string. For `tool_use`, the tool's input as JSON text; for `tool_result`, the output.                          |
| `tool_use_id` | Required for `tool_use` and `tool_result`, which share it.                                                              |
| `tool_name`   | Required for `tool_use`.                                                                                                |
| `model`       | Optional, like in the list.                                                                                             |
| `created_at`  | Optional RFC 3339 date. **Give it whenever the agent has it**: see [Messages without a date](#messages-without-a-date). |

### Limits and failures

| Limit    | `list`             | `read`                                      |
| -------- | ------------------ | ------------------------------------------- |
| Duration | 30 seconds         | 120 seconds                                 |
| `stdout` | 8 MiB, 20,000 rows | 128 MiB, parsed while the command prints it |

Both run by direct exec with `stdin` closed, from the user's home directory, and
under the managed process policy for a managed package. Past a limit the process
tree is stopped and the command fails: the host never imports part of a
transcript. Unknown fields are ignored; one row or line that breaks a rule rejects
the whole output.

- **A failure the package reports** is a non-zero exit whose last line is
  `{"message": "..."}`, even after some messages were printed. The user reads it.
- **Any other non-zero exit**, a crash, a timeout and a rejected output are errors
  too. Unlike the other optional commands, none reads as "not supported": the
  package declared the command.
- An invalid or timed-out `host-integration` is an error on the import screen, not
  "not supported", and is run again when the user asks again.

### Import without the command

When `conversationHistory` is not declared, the host uses standard ACP if the
connector advertises both `sessionCapabilities.list` and `loadSession`. Learning
that takes a launch, so it happens only when the import screen asks, never at
startup or in a passive read. The answer is kept for the life of the process and
dropped after a connector `update`; a failed probe is an error, and the next
request tries again.

| Step  | What the host sends                                                                                                                                          | Bound                                           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| Probe | `initialize`                                                                                                                                                 | 20 seconds                                      |
| List  | `initialize`, then `session/list` with each folder as `cwd`, page after page. Rows of other folders are dropped, whether or not the agent applies the filter | 60 seconds, 1,000 pages per folder, 20,000 rows |
| Read  | `initialize`, `session/list` for the folder, `session/load`, then `session/close` when advertised                                                            | 120 seconds, 128 MiB of messages                |

Each step runs its own connector process and stops its whole tree. It never sends
`session/prompt` or `session/new`; the client offers no file system or terminal,
and answers every request of the agent with "method not found". A conversation
missing from the list, or that `session/load` refuses with `-32002`, is "not
found".

The transcript is what the agent replays in `session/update` before it answers
`session/load`. It goes through the mappers of a live session, so an imported tool
call looks like one that ran in CadencR. What ACP does not carry is lost:

- **Dates:** see below. The list has `updatedAt` only: no start, model or branch.
- **Message limits:** consecutive chunks of one author are one message unless their
  `messageId` differs.
- **Images, audio and embedded files** are dropped; a `resource_link` becomes a
  text link.
- **Sub-agents:** the work under a sub-agent's call is dropped, its result stays.

Implement the command when the agent's ACP list is incomplete, or its replay loses
something the user would miss. Cursor's ACP list, for example, does not include the
conversations started in its terminal interface.

### Messages without a date

The order of the messages is the order received, whatever their dates. A message
without `created_at` is never given an invented one: the host stores the time of
the import. **Sync from CLI** adds the messages newer than the last one it has, so
it cannot place an undated message: for such a conversation it adds nothing. A
conversation imported over ACP is in this case; the user continues it in CadencR,
or deletes it and imports it again to get what was added elsewhere.

## Goals

Some agents work towards a goal across turns until it is met. A connector whose
native agent reports one sends it in a `session_info_update`, under
`update._meta.cadencr.goal`, each time it changes and once after a session is
resumed (Rust SDK: `meta::goal_meta`):

```json
{
  "objective": "Make every test pass",
  "status": "active",
  "tokens_used": 12400,
  "token_budget": 31000,
  "time_used_seconds": 65,
  "note": "Two tests still fail",
  "controls": [
    { "action": "pause", "prompt": "/goal pause" },
    { "action": "stop", "prompt": "/goal clear" }
  ]
}
```

- `status`: `active`, `paused`, `blocked` (needs the user), `usage_limited` (the
  account's limit stopped it), `budget_limited` (its own token budget is used
  up) or `complete`. `null` in place of the object says there is no goal any
  more.
- `tokens_used`, `token_budget`, `time_used_seconds` and `note` are optional.
  Leave out what the agent does not report: the interface shows a share only
  when there is a budget, and no figure it was not given.
- `controls` lists what the agent takes in this state, out of `pause`, `resume`
  and `stop`, with the prompt that performs each. The host shows these buttons
  and no other, sends the prompt when the user presses one, and shows the
  change once a new goal object reports it. Pausing or stopping an active goal
  ends the running turn first. A `blocked` goal without any is over, as a
  `complete` one is: the user can hide it, and their next prompt does.

A goal belongs to the native session that reported it: one is shown only for a
connector whose sessions can be resumed, and no longer after `/clear` or a rewind.

Report the native turns an agent chains for its goal as one: each turn end
tells the user the agent has finished. A joined turn that opens with text starts
it with a blank line, as neighbouring texts are read back end to end.

An object that breaks a rule is dropped with a warning in the service log. A
connector that sends none shows nothing: the host never guesses a goal from
what the user typed. The update stays out of the transcript.

## Session-time reconciliation

The pre-session result is necessary for selection but is not trusted forever.
Immediately after `session/new`, before the first prompt, Cadencr:

1. finds the live ACP selector using the ID returned by `models`;
2. verifies that the selected model still exists in its live choices;
3. sends `session/set_config_option` with the selected value;
4. replaces its snapshot with the authoritative response;
5. verifies that the response confirms the selected model.

Any missing selector, stale model, refusal, or mismatched response aborts the
session before `session/prompt`. Cadencr never sends a speculative first prompt
to discover what models exist.

## Durable ACP v1 resume

Durable resume remains handshake-owned rather than descriptor-owned. The host
persists resume IDs only after the connector advertised stable resume or legacy
load, rechecks a stored ID against a newly spawned connector, and fails visibly
rather than silently creating empty provider context. It uses this precedence:

1. return an opaque, stable ID from `session/new`;
2. prefer `sessionCapabilities.resume` plus `session/resume` when advertised;
3. fall back to legacy `loadSession` plus `session/load` for compatible agents;
4. reject missing, stale, workspace-mismatched, or unsupported IDs instead of
   calling `session/new`;
5. return the same complete configuration snapshot shape as `session/new` from
   either restore method;
6. advertise `sessionCapabilities.close` and implement `session/close` when the
   connector can release an active native session cleanly.

Cadencr sends an advertised close request with a bounded timeout before it
drains and terminates the connector process. Resume and close support never
appears in the descriptor. `session/resume` is preferred because it restores
provider context without transcript replay; Cadencr already owns the visible
transcript.

## Question and plan gates

Connectors that need the user's answer (questions, plan approval) raise a
standard `session/request_permission` whose `toolCall.name` is
`AskUserQuestion` or `ExitPlanMode`, and read the answer from the response's
`_meta.updatedInput` (input) and `_meta.feedback` (free text). The normative
rules are in
[`INSTALLED_ACP_PROVIDERS.md`](./INSTALLED_ACP_PROVIDERS.md#host-conventions-for-input-collecting-gates).

## Rust SDK

The SDK supplies the command parser and ACP v1 output types. Provider authors
implement only the provider-owned discovery and runtime bridge:

```rust
use std::ffi::OsString;
use std::path::Path;
use std::process::ExitCode;

use agent_client_protocol::schema::v1::SessionConfigOption;
use cadencr_provider_sdk::{run_cli, CadencrProvider, ProviderError};

struct MyProvider;

impl CadencrProvider for MyProvider {
    fn models(
        &self,
        cwd: &Path,
        provider_args: &[OsString],
    ) -> Result<Vec<SessionConfigOption>, ProviderError> {
        // Call and parse the provider-native model API here.
        todo!()
    }

    fn run_acp(&self, provider_args: &[OsString]) -> Result<ExitCode, ProviderError> {
        // Speak ACP directly or delegate to an ACP adapter here.
        todo!()
    }

    fn version(&self) -> &str {
        env!("CARGO_PKG_VERSION")
    }
}

fn main() -> ExitCode {
    run_cli(&MyProvider)
}
```

Optional commands are trait methods with defaults: `updates` / `update`,
`host_integration()` and `slash_commands(cwd)` (default `None`: exits
non-zero, read as "not supported"; an `Err` is printed as `{"message"}`),
`quota()` (default `QuotaReport::NotSupported`), and `conversation_history()`
(default `None`). Returning a `ConversationHistory` answers both `conversations`
commands and declares `conversationHistory` by itself.

Rust is the supported reference implementation, not a protocol requirement.
A package written in another language is compatible only if it implements the
same executable contract and passes the same conformance tests.

## Existing connectors

- [Cursor](../../plugins/providers/cursor/README.md) and
  [Antigravity](../../plugins/providers/antigravity/README.md) are written in Rust with the
  SDK and published through the marketplace.
- [Pi](https://github.com/edjubert/cadencr-plugin-provider-pi) is maintained outside this
  repository. It maps native `pi --mode rpc` to ACP directly.

The host contains no dependency, asset or model parser for any of them.

## Developer workspace generator

Settings → Providers → **Add provider** creates the local authoring workflow;
it is not a marketplace installer. Cadencr creates:

- an ordinary `kind=user` project under
  `~/.cadencr/provider-workspaces/<provider-id>/`;
- an ordinary `ws-session` conversation with no forced pane layout, worktree
  mode, provider, or model;
- a Git repository with an initial Cadencr-authored commit;
- `README.md` for the developer and `INSTRUCTION.md` containing the executable,
  model discovery, ACP v1, icon, testing, and security requirements for their agent;
- a descriptor prepared to load a connector-owned root `icon.svg`, which the
  implementing agent adds inside the connector repository rather than to
  Cadencr's source tree;
- a restart-gated local descriptor targeting the stable generated build output
  `bin/provider` (`bin/provider.exe` on Windows).

The developer asks their normal configured agent to read `INSTRUCTION.md` and
implement the connector. If their normal worktree workflow was used, they merge
the changes back into the project checkout and build the stable executable
there. They must restart Cadencr between connector changes before testing:
provider registration is fixed for the service process lifetime, and hot reload
is deliberately unsupported.

The generated repository is language-neutral. Rust and
`cadencr-provider-sdk` are the supported reference path, but another language
is compatible when its executable implements this same command and ACP v1
contract. No arbitrary executable, argument, or environment form is exposed to
normal users.

The checked-in authoring template at
`packages/plugins/src/plugin_bundles/provider/templates/INSTRUCTION.md`
is the exact file copied into new repositories. Keep changes to the executable
contract synchronized with that template so provider authors and the public
specification receive the same requirements.

### Local icon contract

The connector repository owns its branding. Provider authors add `icon.svg` at
the repository root; they never add an ID, import, or asset to Cadencr's source
tree. The generated descriptor already declares `agent.icon: "icon.svg"` and an
absolute host-only `installation.assets.directory` pointing at that repository.

On startup, Cadencr canonicalizes both paths, refuses symlink/path escapes,
accepts only Chromium-renderable image extensions, caps the file at 128 KiB,
and exposes only a base64 `data:image/...` value through the provider catalog.
The renderer never receives the local directory. A missing or invalid icon is a
packaging diagnostic from `GET /api/agents/installed-providers` with a neutral
UI fallback; it does not make an otherwise runnable connector unavailable.

## Managed package/index contract

The executable contract now has a strict, versioned downloadable-package
envelope and backend in `packages/agents/src/providers/installed/managed/`. The
in-app marketplace drives it through the loopback API below. A build admits
packages only when it carries the signing key and the HTTPS blocklist source
([release configuration](../MARKETPLACE_RELEASE_CONFIG.md)).

### Package and index

The portable agent payload remains a lossless ACP Registry entry. A separate,
versioned Cadencr envelope supplies host policy without adding runtime
capabilities to that payload:

| Required data | Rule                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| Identity      | Normalized provider ID and exact semantic package version; built-in IDs and aliases remain reserved.               |
| Compatibility | Explicit minimum and optional maximum Cadencr version.                                                             |
| Target        | Exactly one selected distribution matching the current OS and architecture.                                        |
| Artifact      | Immutable archive URL plus required SHA-256 for binary archives; moving versions and ranges are rejected.          |
| Executable    | Relative path inside the archive plus an argument array; no shell command.                                         |
| Assets        | Relative, bounded icon plus optional readme/license paths inside the same package root.                            |
| Environment   | Non-secret launch configuration only. Provider credentials and provider-account authentication data are forbidden. |
| Trust         | Signed registry/index entry and publisher identity, kept separate from ACP conformance.                            |

Package parsing is lossless for portable ACP root fields and strict for the
Cadencr host envelope. Unknown host-policy fields fail closed rather than being
silently ignored. Contract v1 validates deterministic package ordering, exact
semantic versions, inclusive application compatibility, every declared binary
target, mandatory SHA-256, HTTPS artifacts, bounded relative executable/assets,
and the ban on credential/authentication data. Resolution selects only the
exact current ACP Registry platform key; it never falls back to another target
or to `npx`/`uvx`.

The detached Ed25519 signature covers canonical compact JSON bytes for this
validated envelope. Schema validation alone does not establish trust: only the
host-owned keyring can turn it into a verified index consumable by the
installer. Release builds provision the key id/public key and blocklist URL at
compile time through `CADENCR_MANAGED_PROVIDER_KEY_ID`,
`CADENCR_MANAGED_PROVIDER_PUBLIC_KEY_BASE64`, and
`CADENCR_MANAGED_PROVIDER_BLOCKLIST_URL`. A build without those pins fails
closed with `TRUST_NOT_CONFIGURED`; request-supplied public keys and source URLs
are never roots of trust.

### Installation transaction

For install or update, the backend performs this ordered transaction:

1. choose the exact compatible current-platform distribution;
2. download into a bounded staging directory outside the active installation;
3. verify the signed index/entry and artifact SHA-256 before extraction;
4. reject path traversal, absolute paths, duplicate entries, escaping symlinks,
   oversized entries/archives, and unsupported file types;
5. ensure every executable and declared asset canonicalizes inside the staged
   package root, and apply restrictive file/directory permissions;
6. run the conformance probes below against the staged executable;
7. atomically rename the staged tree into
   `<settings-sibling>/provider-installations/<id>/<version>/<sha256>/`, then
   atomically write `state.json`, the sole authoritative activation pointer;
8. derive the startup descriptor from that desired state. A projection failure
   is recoverable: startup reconciles it before descriptor scanning and
   suppresses a stale managed descriptor if reconciliation still fails;
9. record source, digest, installed version, previous version, conformance
   receipt, activation state, and timestamps in durable install history;
10. leave prior immutable versions, history, and redacted quarantine evidence
    retained, except that a launch refused repeatedly for one cause keeps its
    latest record only. Garbage collection and an explicit retention cap are
    deferred; current uninstall removes activation, not audit or rollback bytes.

A failure before activation removes only staging data and leaves the current
version unchanged. Cleanup failures are returned and the stable failure gate is
written to the private quarantine ledger; they are not log-only. Update uses a
compare-and-swap on the complete prior activation, including enablement, so a
concurrent remove/update/enable cannot resurrect or overwrite state. Rollback
re-verifies the retained signed index with the current host keyring, checks the
complete payload manifest and blocklist, reruns prompt-free conformance in a new
empty workspace, checks that conformance did not mutate package bytes, and only
then performs the same activation compare-and-swap.

Disable, uninstall, update, and rollback never delete Cadencr sessions or
transcripts. An active provider ID remains reserved until restart, matching the
immutable runtime-registry rule. After an update or rollback the running process
keeps launching the revision it started with, under the same launch checks, until
the restart that applies the change. Disable and removal refuse new launches at
once; a removal also ends every earlier revision, even after a reinstall.
Managed descriptors cannot be modified through the local-descriptor lifecycle
API; callers receive `USE_MANAGED_PROVIDER_API`.

### Bounded conformance before activation

Conformance is compatibility evidence, not a trust or authentication decision:

| Probe                | Required assertion                                                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`            | Exits successfully within bounds and returns one connector version.                                                                                                                                                 |
| `models`             | Returns a verified non-empty model selector/default within the existing 10-second and 1-MiB limits.                                                                                                                 |
| `initialize`         | Negotiates ACP v1 and reports parseable capabilities.                                                                                                                                                               |
| Disposable session   | `session/new` returns an ID and the same selector ID and ordered model choices as discovery. Its initial model may differ, but must be a valid choice.                                                              |
| Model reconciliation | The selected model can be set and is authoritatively confirmed before prompting.                                                                                                                                    |
| Cleanup              | The disposable session is closed when advertised and the complete process tree is drained within a bound without sending a billable prompt.                                                                         |
| Resume compatibility | If advertised, `session/resume` is probed; legacy `session/load` is tested only as fallback. Unsupported explicit resume must fail rather than start fresh.                                                         |
| Close compatibility  | If advertised, `session/close` releases the disposable session within a bound.                                                                                                                                      |
| `conversations`      | Only if `host-integration` declares `conversationHistory`: `list` on the empty probe workspace prints a valid array, and `read` of an unknown id prints `{"not_found":true}`. A package without the command passes. |

The installer records stable rejection/quarantine codes and a non-secret
conformance receipt: exact connector version, ordered model IDs/default and
selector ID, advertised resume/load/close probe outcomes, explicit unprobed
prompt state, and whether an OS sandbox was applied. It never invokes or tests
provider-account authentication; a preconfigured native CLI is a user
prerequisite, and missing configuration is an actionable availability error.

Some agents retain a conversation only after its first user turn. If the fresh
restore returns JSON-RPC `-32602` with `data.message` exactly identifying this
probe's disposable session as `Session "<id>" not found`, its advertised restore
and unverified close outcomes remain `Unprobed`, never `Passed`. Conformance does
not send a prompt to make the session persistent or create replacement context.
Other restore failures and mismatched restored configuration still reject the
package. This exception applies only to the empty installation probe; runtime
resume/load keeps rejecting absent conversation IDs without starting anew.

### Registry, blocklist, and process policy

The backend provides:

- signed-index ingestion through a host-pinned Ed25519 keyring, with the exact
  signed envelope retained in every immutable receipt;
- a startup-fetched, bounded, signed HTTPS blocklist cache. Network failure may
  use a still-valid verified cache; matching, corrupt, or expired cached policy
  fails launch closed. When a blocklist URL is configured, a missing verified
  cache also refuses install/launch. Cache publication is serialized and rejects
  older or conflicting same-timestamp policy, including after cache expiry. A
  newly verified policy may repair an invalid/untrusted cache. Inventory reports missing/verified/invalid cache state,
  signer, expiry, and safe failure code;
- complete payload-manifest, checksum, receipt, signed-entry, and blocklist
  re-verification at rollback and immediately before both `models` and `run`;
- direct execution with a sanitized inherited environment, empty conformance
  workspace, bounded one-shot commands and output, process-tree termination,
  and CPU/memory limits where the OS supports them. Inventory reports unavailable
  controls honestly; this is not a filesystem/network sandbox;
- loopback install, update, rollback, enable/disable, uninstall, inventory, and
  blocklist-refresh endpoints with durable state, history, and redacted
  quarantine evidence. Mutations are restart-gated because the runtime registry
  remains immutable for one service process.

The local developer workflow remains separate and is not a general-purpose "add
any CLI" flow.

### Local integrity boundary

"Immutable revision" means version/digest-addressed storage which the installer
does not overwrite with different package contents. It does not mean OS-enforced
read-only storage. Launch checks re-read the signed receipt and package bytes,
but execution still opens the executable by pathname afterward. A process with
the same user's filesystem privileges can race that check or modify connector
dependencies after it; this implementation is not tamper-proof against an
already-compromised local user account. Executing a verified executable handle
alone would also not pin a script interpreter's subsequently loaded files.

Keep launch-time verification on every `models` and `run` invocation. Do not
describe it as atomic verify-and-execute or treat process containment as a
filesystem/network sandbox.

### Managed lifecycle API

All mutations are host-authenticated and loopback-only:

| Operation           | Endpoint                                                    |
| ------------------- | ----------------------------------------------------------- |
| Official catalog    | `GET /api/agents/managed-providers/catalog`                 |
| Refresh catalog     | `POST /api/agents/managed-providers/catalog/refresh`        |
| Inventory           | `GET /api/agents/managed-providers`                         |
| Install             | `POST /api/agents/managed-providers`                        |
| Update              | `POST /api/agents/managed-providers/{provider_id}/update`   |
| Rollback            | `POST /api/agents/managed-providers/{provider_id}/rollback` |
| Enable/disable      | `PUT /api/agents/managed-providers/{provider_id}/enabled`   |
| Remove activation   | `DELETE /api/agents/managed-providers/{provider_id}`        |
| Refresh kill switch | `POST /api/agents/managed-providers/blocklist/refresh`      |

Install/update requests carry the signed index envelope, provider id, and exact
version—not a public key, registry URL, arbitrary executable, or credential.
Responses report active/current-versus-next-restart state, retained history,
quarantine records, blocklist health, and applied/unavailable process controls.

### Invariants

- TAR parsing counts all physical headers toward the 4,096-entry limit and
  bounds the entire decompressed stream, including padding and trailing data.
  GNU longname and local PAX metadata are limited to 64 KiB each; nonempty
  directory bodies, global/link/sparse extensions, and differing PAX/physical
  sizes are rejected. Archive metadata never applies ownership or extended
  attributes to installed files.
- Reinstalling an identical revision may use a newer signed catalog containing
  unrelated package changes. The selected signed package and immutable launch,
  asset, checksum, and payload metadata must still agree; the original receipt
  and its signed evidence are retained.
- The quarantine ledger records package failures. Launches refused because the
  user disabled or removed the provider are not recorded, and a launch refused
  repeatedly for one cause keeps its latest record only.
- Quarantine append operations serialize the complete read/modify/write cycle.
  A corrupt provider state, receipt, or quarantine ledger produces per-entry
  `error_code` / redacted `error` diagnostics instead of hiding other installs or
  failing an unrelated successful mutation's response.
- Disable does not need an intact receipt or payload. It retires the runtime
  descriptor while retaining disabled desired state and identity reservation.
  Re-enable must still pass verification; changes require a restart.
- One-shot command cleanup retains process-tree ownership even after the parent
  exits, so descendants holding stdout/stderr cannot survive a capture timeout.

- Startup-registration readiness in inventory uses the same receipt identity,
  payload, and descriptor validation as startup reconciliation. It is distinct
  from launch authorization: signatures and blocklist policy are still checked
  at each launch. Disabled IDs remain reserved even without a descriptor.
- Mutation responses inspect only the affected provider. Full inventory builds
  one startup-ID lookup, and expensive inventory, launch-verification, and
  admission filesystem work is dispatched to blocking workers.
- Concurrent commits of an identical immutable revision verify and reuse the
  winning destination; a differing revision's metadata or payload remains an
  error.
