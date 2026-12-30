# Provider status — Claude Code

The catalog contract is pinned by
[`claude_code_catalog.json`](../../packages/claude-code/tests/fixtures/provider_parity/v1/claude_code_catalog.json)
and asserted by an inline adapter test. It covers bootstrap identity, fallback
models, ordering, and default without depending on a locally installed CLI.

Status of the Claude Code adapter against [`FEATURES.md`](./FEATURES.md).

The [Claude Code adapter](../../packages/claude-code/src/lib.rs) speaks to
the `claude` CLI via the [SDK](../../packages/claude-agent-sdk-rs/).
The [service assembly](../../packages/service/src/assembly/mod.rs) registers one
static instance. Startup warmup, local and mesh requests, and live sessions
share its catalogs and learned context windows. The [host](../../packages/agents/src/claude_code/)
owns profile storage, custom models, CLI updates, process tracking, and MCP trust. The wire protocol is line-delimited
JSON on the CLI's stdio (`--output-format stream-json
--include-partial-messages`) plus typed `control_request` /
`control_response` envelopes for out-of-band commands.

## Status matrix

| # | Feature | Status | Notes |
|---|---|---|---|
| 1 | Modes: plan / build / accept-edits | ✅ | `--permission-mode` at spawn; `set_permission_mode` control request mid-session. The CLI applies the new mode immediately to subsequent tool requests in the running turn. Claude-supported modes are translated by the adapter; shared modes are not assumed to have a native equivalent. |
| 2 | Thinking | ✅ | `ContentBlock::Thinking` and `ContentDelta::ThinkingDelta` mapped to runtime thinking blocks/deltas. `--thinking-display summarized` always on. |
| 3 | Partial / streaming messages | ✅ | `StreamEventData::ContentBlockStart/Delta/Stop` + `Result` turn-complete. Indexes assigned by the CLI. |
| 4 | Bash tool calls + outputs | ✅ | `Bash` is a native CLI tool; results flow back as `ToolResult` user-messages. |
| 5 | Edits / Writes / Patch | ✅ | `Write`, `Edit`, `MultiEdit` are native; canonical names are preserved. `ApplyPatch` not used (Claude does not emit it). |
| 6 | Sub-agents | ✅ | `Agent` tool (`Task` on older CLIs) or a `Skill` that forks, + `parent_tool_use_id` on every child message; preserved verbatim. |
| 7 | Todo | ✅ | Native `TaskCreate` / `TaskUpdate` tools (`TodoWrite` on older CLIs), switched on at every spawn: recent models ship without them. |
| 8 | Thinking level changes | ✅ | `CLAUDE_CODE_EFFORT_LEVEL` env + `--effort` at spawn; effort changes re-spawn the session transparently for the user. |
| 9 | Model selection changes | ✅ | The next turn uses the selected model. The host can resume the conversation or switch a live runtime with `set_model`. |
| 10 | Permissions: yes / no / always / session | ✅ | SDK `can_use_tool` callback bridged to Cadencr's permission UI. `AllowFuture` writes a `PermissionUpdate` to `userSettings` / `projectSettings` / `localSettings`. |
| 11 | MCP | ✅ | `--mcp-config` at spawn, status from `initialize.mcp_servers`. |
| 12 | Plan approval | ✅ | `ExitPlanMode` gated through `can_use_tool`; on approve, `post_plan_approval_mode_wire` picks `Auto` for capable models else `AcceptEdits`. |
| 13 | Context usage | ✅ | Authoritative `result.modelUsage[model].contextWindow`; `usage.total_input_tokens()` includes cache tokens. |
| 14 | Compaction | ✅ | `compact_boundary` system events mapped to `CompactBoundary { trigger, pre_tokens }`. `/compact` is the CLI's own command, sent as a prompt. |
| 15 | Command + skill list | ✅ | `initialize.commands` with a bundled fallback. Filesystem and synced skills appear as `Skill`. |
| 16 | Replay / send-target detection | ✅ | `--resume <uuid>` on spawn; subsequent user messages routed via `session_id` on the user envelope. |

Legend: ✅ implemented · 🟡 partial · ❌ missing.

---

## Per-feature behavior

### 1. Modes: plan / build / accept-edits

Cadencr's `RuntimePermissionMode` is mapped to the CLI's
`--permission-mode` flag at spawn time
(`packages/claude-code/src/session.rs::map_permission_mode`):

| Cadencr mode | CLI flag |
|---|---|
| `Default` | `default` |
| `AcceptEdits` | `acceptEdits` |
| `BypassPermissions` | `bypassPermissions` |
| `Plan` | `plan` |
| `Auto` | `auto` |
| `DontAsk` | `dontAsk` |

Mid-session, the adapter calls `Query::set_permission_mode`, which sends:

```json
{ "type": "control_request", "request_id": "...", "request": { "subtype": "set_permission_mode", "mode": "<flag>" } }
```

Per the official Claude Agent SDK
([Configure permissions → During streaming](https://code.claude.com/docs/en/agent-sdk/permissions))
the CLI applies the new mode **immediately to all subsequent tool
requests**, including tool calls in the currently running turn. This is
the contract Cadencr relies on for two cases:

- **Mid-turn chip switch.** The user toggling the chip while the agent
  is editing affects the very next tool call in the same turn — no need
  to wait for a turn boundary.
- **Post-`ExitPlanMode` build mode.** The session's permission handler issues a
  `set_permission_mode` *before* returning `Allow` from `can_use_tool`,
  so the CLI exits plan mode straight into the chosen build mode (`auto`
  for capable models, `acceptEdits` otherwise) without prompting on the
  first edit.

The SDK awaits the matching `control_response` and surfaces
`SdkError::ControlRequestFailed` if the CLI rejects the change, or
`SdkError::Timeout` if no response arrives. The Cadencr WS handler
gates `mode.changed` broadcasts on `Ok(())` so the FE chip never claims
a mode the CLI didn't actually accept (see `no-optimistic-updates.md`).

There is no schema drift between runtime modes and CLI modes — they
are 1:1.

### 2. Thinking

Two SDK shapes feed the runtime:

- Block form: `ContentBlock::Thinking { thinking }` (final, attached to
  an assistant message). Mapped to `RuntimeContentBlock::Thinking`.
- Streaming form: `ContentDelta::ThinkingDelta { thinking }` inside
  `StreamEventData::ContentBlockDelta`. Mapped to
  `RuntimeContentDelta::Thinking` keyed on the same block index the
  start event used.

The CLI is always launched with `--thinking-display summarized` so the
UI never receives raw chain-of-thought. Opus 4.7+ disables thinking by
default; Cadencr forces summarized output explicitly.

### 3. Partial / streaming messages

The CLI runs with `--output-format stream-json
--include-partial-messages`. The SDK's reader task
(`packages/claude-agent-sdk-rs/src/query/reader.rs`) deserializes each NDJSON line into
`SdkMessage` and forwards it on an mpsc channel. Stream event mapping:

| SDK | Runtime |
|---|---|
| `StreamEvent::MessageStart` | `RuntimeStreamEvent::MessageStart` |
| `StreamEvent::ContentBlockStart` | `RuntimeStreamEvent::ContentBlockStart` |
| `StreamEvent::ContentBlockDelta { TextDelta / ThinkingDelta / InputJsonDelta }` | `RuntimeStreamEvent::ContentBlockDelta` |
| `StreamEvent::ContentBlockStop` | `RuntimeStreamEvent::ContentBlockStop` |
| `Result { subtype, usage, … }` | `RuntimeEventKind::Result` + populated `RuntimeEventMetadata.usage` and `context_window` |

Block indexes come straight from the CLI; the adapter does not rewrite
them.

### 4. Bash tool calls + outputs

Bash is a native CLI tool. Tool invocation arrives as a
`ContentBlock::ToolUse { name: "Bash", input: { command, … } }`; tool
output arrives as a `UserMessage` with a
`ContentBlock::ToolResult { tool_use_id, is_error, content }` whose
`content` carries stdout/stderr packed by the CLI (typically a JSON
object or string, mirrored verbatim).

The adapter does not parse the Bash output — it forwards the content as
`RuntimeUserContentBlock::ToolResult` with `is_error` and the raw value
intact, leaving formatting to the renderer.

### 5. Edits / Writes / Patch

`Write`, `Edit`, and `MultiEdit` arrive as standard `ToolUse` blocks with
their canonical names. Their input JSON streams via `InputJsonDelta`, so
the UI sees the file path immediately and the body as it accumulates.

`ApplyPatch` is not used — Claude Code's CLI does not emit it. Diffs
shown by Cadencr are recomputed by the renderer from
`(old_string, new_string)` (`Edit`), the `edits` array (`MultiEdit`), or
pre/post file contents (`Write`).

### 6. Sub-agents

The `Agent` tool (`Task` on older CLIs) spawns a sub-agent. The CLI emits subsequent messages
from the child carrying `parent_tool_use_id` set to the spawning
call's `tool_use_id`. The adapter preserves that field on every
`AssistantMessage`, `UserMessage`, and `StreamEvent` mapping it
forwards (`packages/claude-code/src/events.rs`).

The [adapter](../../packages/claude-code/src/subagents.rs) also correlates
task lifecycle events with tool results so background launches and
completions remain distinct. The UI uses `parent_tool_use_id` to render
the child block under its parent.

A skill declared with `context: fork` runs in a sub-agent as well, behind an
ordinary `Skill` call that nothing in its arguments tells apart from a skill
loaded into the conversation. The adapter
([`skills.rs`](../../packages/claude-code/src/subagents/skills.rs)) therefore
remembers every `Skill` call and reports it as a sub-agent on the first proof: a
`task_started` naming a `subagent_type`, a child message, or a result with
`status: "forked"`. Two details of that result matter: it says `success: true`
even when the fork failed, so the outcome comes from the `task_notification`
that precedes it, and its text wraps the report in a preamble the adapter
removes.

The CLI makes no `Skill` call for a forked skill the user types (`/my-skill`).
It announces it with a `task_started` that has a `subagent_type`, the
description `/my-skill` and no `tool_use_id`, then says nothing of what the fork
does until it ends: its messages come all at once, under the parent
`forked-command-my-skill`, the same for every run. The adapter
([`typed_forks.rs`](../../packages/claude-code/src/subagents/typed_forks.rs))
adds the missing `Skill` call and its result under an id of the run's own
(`typed-skill-<task_id>`) and moves those messages to it. The card therefore
shows at once and its actions only at the end. The added result is empty,
because the CLI sends the answer as a message of the conversation.

Past the adapter, the name `Skill` never decides what is a sub-agent: the
service marks the block (`AgentBlock.subagent`) from its registry,
`agent_subagent_runs`, and pushes `session.subagent_updated` for a live one. The
desktop reads the name for one thing: a `Skill` card with an empty result has no
report of its own, while an `Agent` card falls back on its last text.

### 7. Todo

The CLI keeps its list with `TaskCreate`, `TaskUpdate`, `TaskList` and
`TaskGet`. It leaves them out for recent models unless
`CLAUDE_CODE_ENABLE_TODO_TOOLS` is set, so the adapter sets it to `1` on every
spawn except a naming run (`packages/claude-code/src/env_defaults.rs`). A value
from the profile or the service's environment wins. The tools are deferred
behind `ToolSearch`, so a request only carries their names.

The service and the desktop replay the `Task*` calls into the canonical list
(`packages/conversations/src/sessions/repository/task_todos.rs`,
`packages/desktop/src/stores/ws-task-todos.ts`). The desktop only holds the end
of a long conversation, so it replays its calls over the list the service read
from all of it. Sub-agents share the parent's list and its ids.

Older CLIs use `TodoWrite`, whose input already matches the canonical schema:

```json
{ "todos": [{ "content": "...", "status": "pending|in_progress|completed", "activeForm": "..." }] }
```

The adapter forwards both untouched. Cadencr does not maintain its own
todo state — the list is a UX projection of the model's view.

### 8. Thinking level changes

Effort is plumbed via two channels at spawn:

- `CLAUDE_CODE_EFFORT_LEVEL` env var (the channel current CLI versions
  honor reliably; tracked upstream as anthropics/claude-code#41028).
- `--effort <level>` flag (kept for forward compatibility).

Mid-session changes go through the normal "edit session settings →
respawn under the resumed session id" flow, so to shared code the
change is transparent — same `session_id`, same conversation, new
effort applied to the next turn.

The legal effort set per model comes from the CLI's `initialize`
response (`supported_effort_levels`); shared code never hardcodes it.

### 9. Model selection changes

When a new prompt changes the model, the [host](../../packages/conversations/src/ws_session/runtime/prompt/prompt_runtime_config.rs)
normally starts a new CLI process with `--resume` and the selected model.
For a live change, the adapter resolves the model against the profile's
catalog from session startup, using the same alias rules as a new launch.

`Query::set_model(model)` sends:

```json
{ "type": "control_request", "request_id": "...", "request": { "subtype": "set_model", "model": "<id>" } }
```

The CLI applies the new model on the next user turn — the in-flight
turn keeps the model it started with — and the SDK awaits the matching
`control_response` before returning. The runtime exposes this via
`AgentRuntimeSession::set_model`. Available models come from
`initialize.models`, which reports each model's capabilities.
The adapter leaves fast mode out of the catalog until the transport can
apply it to a live session.

### 10. Permissions: yes / no / always / session

Claude Code uses the **hook pattern**: at spawn, the adapter installs a
`CanUseTool` callback. When the CLI needs permission it sends:

```json
{ "type": "control_request", "request": {
  "subtype": "can_use_tool",
  "tool_name": "...",
  "input": { … },
  "permission_suggestions": [ { "destination": "userSettings", "rule": "..." } ]
} }
```

The SDK invokes the callback synchronously (the CLI blocks). The
callback (`ClaudeCanUseToolAdapter`) hands the request to Cadencr's
`permission_bridge`, awaits the user's decision, and returns:

- `Allow { updated_input, updated_permissions, tool_use_id }` for
  `AllowOnce` and `AllowFuture` (the latter sets
  `updated_permissions` from `permission_suggestions`).
- `Deny { message, interrupt, tool_use_id }` for `Deny`.

Persistence destinations (`userSettings` / `projectSettings` /
`localSettings`) come from the CLI's suggestion; the adapter does not
invent them.

Two pseudo-tools route through the same channel:

- `AskUserQuestion` — Cadencr returns `Allow` with `updated_input` set
  to the user's textual answer.
- `ExitPlanMode` — see §12.

Because permissions are handled inside the SDK, **no
`RuntimePermissionRequest` events appear on the runtime stream** for
Claude Code. Shared code that sees no events here is correct.

### 11. MCP

MCP servers go in via `--mcp-config` at spawn:

```json
{ "mcpServers": { "<name>": { "type": "stdio", "command": "...", "args": [...], "env": {...} } } }
```

Stdio is the path Cadencr uses; the SDK also supports SSE and HTTP.

`initialize.mcp_servers: [{ name, status }]` populates
`RuntimeInitEvent.mcp_servers`. Status is whatever the CLI reports —
the adapter does not optimistically mark servers connected.

The CLI also accepts a `set_mcp_servers` control request to replace the
servers mid-session. Cadencr does not send it: a changed configuration
applies at the next spawn.

Tool names from MCP servers arrive without explicit namespacing in the
CLI's `initialize.tools` list; Cadencr treats them like any other tool
for permission gating.

### 12. Plan approval

In `Plan` mode, the CLI blocks risky tools and produces a plan. When
the plan is ready, the CLI calls `can_use_tool` with
`tool_name: "ExitPlanMode"` and `input.plan` set to the plan text. The
adapter forwards this through the permission bridge as a
`PlanApproval`-kind request.

On `Allow`, Cadencr issues a `set_permission_mode` to the build mode
chosen by `post_plan_approval_mode_wire(model)`:

- Models that advertise `supports_auto_mode = true` (Sonnet 4.6+, Opus
  4.6+, Sonnet 4.7+, …) → `auto`.
- Older capable models → `acceptEdits`.

The catalog is the live `initialize.models` — the adapter
also handles aliases (`sonnet`, `opus`, `default`) by resolving them
against models the catalog advertises.

On `Deny`, the session stays in plan mode.

### 13. Context usage

Each `Result` message carries:

```json
"modelUsage": {
  "claude-opus-4-7[1m]": { "contextWindow": 1000000, "inputTokens": 500, "outputTokens": 100 }
}
```

`context_window_for_model_from_raw` extracts the right entry —
preferring an exact id match, falling back to the single-entry case for
alias models. The result populates
`RuntimeEventMetadata.context_window`.

`Usage.total_input_tokens()` sums `input_tokens` plus
`cache_creation_input_tokens` and `cache_read_input_tokens`, since
cached tokens consume the window.

### Usage limits

The account's windows (5-hour, weekly, weekly per model) come from two places,
both the CLI's own (`packages/claude-code/src/quota.rs`):

- the `get_usage` control request, sent to a CLI process started for it with the
  profile's environment. It sends no prompt and uses no tokens;
- `rate_limit_event` during a session, which names some of the windows and is
  merged into the last reading.

An account billed by usage (API key, Bedrock, Vertex) has no windows and reads
as "not applicable". Extra usage is reported as credits. A turn refused by a
limit fails with `API_ERROR_429`, which a passing refusal uses too: the windows
read right after it tell which one it was.

### Goals

The CLI runs `/goal <condition>` itself and checks the condition at the end of
each turn. Its stream does not report the goal; the conversation's JSONL does,
as `goal_status` attachments (set, not met yet with the reason, met, failed, cleared).
`packages/claude-code/src/goal.rs` reads the lines added to it while the session runs.

- The note is the reason of the last check. Tokens and time are known only once
  the goal is met, and there is no budget: the interface shows no share.
- A check can judge the goal out of reach (`failed`): the CLI drops it, so it
  shows as blocked with that reason and no action.
- `/goal clear` stops it, without a model call. The CLI has no pause, so none is
  offered.
- The CLI gives its agent goal tools (`SetGoal`…) in the terminal only: under
  `--print` it has none, and one asked to set a goal falls back on a todo list.
  The `project_set_goal` tool of `cadencr-project` stands in for it: it queues
  `/goal <condition>` (the adapter's `goal_command`) in the conversation, which
  goes out when the turn that asked for it ends. A second call before that
  changes the waiting goal. An active one is left alone, as only the user ends
  it: its checks keep the turn going, so another would wait for it. The tool is
  listed with `anthropic/alwaysLoad`: deferred behind tool search, it went unused
  half the time.

### 14. Compaction

The CLI emits `compact_boundary` system messages with
`compact_metadata: { trigger, pre_tokens }`. The adapter maps this to
`RuntimeEventKind::CompactBoundary` carrying the same metadata.

`/compact` belongs to the CLI: it appears in the `/` menu with the CLI's other
commands and goes out as an ordinary prompt. The adapter therefore declares no
`RuntimeCompactionStrategy` and `supports_builtin_compact_command()` returns
`false`, so Cadencr adds no compaction action of its own. The CLI's `compacting`
status opens the compaction in the transcript.

### 15. Command + skill list

The [adapter](../../packages/claude-code/src/slash_catalog.rs) caches a
nonempty list of CLI built-ins for the process. Each menu request scans the
working directory and the selected profile again. Filesystem entries take
precedence over matching CLI names. Synced skills are classified on a copy
of the cached list so one profile cannot change another profile's menu.

### 16. Replay / send-target detection

Resume uses `--resume <session_id>` on spawn — `session_id` is the
UUID captured from the first `Init` system message. The adapter
validates the id is a UUID before passing it through.

For mid-session sends, `stream_input` writes to the CLI's stdin:

```json
{ "type": "user", "message": { "role": "user", "content": [...] }, "session_id": "...", "parent_tool_use_id": null }
```

The CLI routes by `session_id`. There is no separate "target detection"
step — the adapter holds a single live session per slot.

### 17. API failures

The CLI retries a failed API call itself and reports each attempt as
`system/api_retry` (a degraded stream). When it gives up it sends an assistant
message with `is_api_error_message: true`, `api_error_status` (absent when no
HTTP response came back) and `error`, a category; its transcripts spell the two
markers in camelCase. `events/api_retry.rs` turns them into the error's code. A
lost connection or a server failure (5xx, overloaded) is transient: Cadencr
resumes the turn on its own after a delay (`restart_continuations::live`), at
most three times in a row without an answer from the model. Anything the API or
the CLI refuses (login, quota, an invalid prompt) is left to the user.

## Current defaults, profiles, and context

- New Claude conversations default to `Auto`. A model known not to support Auto
  resolves to `AcceptEdits`; the displayed mode follows the effective mode.
- Profiles own environment/custom backend configuration. Session Info selects the
  profile for the next prompt; changing it does not restart the current turn.
- Reported context windows are learned from native provider events and remembered
  across restarts. When the window is unknown, show known token counts with a
  pending state rather than inventing a percentage.
- New-conversation provider/model selection follows the last accepted manual
  prompt across projects, with explicit conversation overrides taking priority.
- Thinking and model choices are reconciled with the selected model's advertised
  capabilities, including native profile defaults.

## Conversation branching

`packages/claude-code/src/branching.rs` implements `SessionBranching` by writing a new transcript
containing the prefix before the selected real user-prompt ordinal. Tool-result,
meta, and compaction-summary records are excluded from prompt counting.

[Rewind & Fork](../REWIND_AND_FORK.md) owns the shared orchestration and code
checkpoint rules. A fork shares the current checkout; it does not restore code.
Provider transcript failure aborts the operation before conversation/code mutation.

## Moved project folders

Claude Code files a folder's transcripts and auto-memory under
`<config>/projects/<encoded path>/` (every non-alphanumeric UTF-16 unit becomes
`-`; a name over 200 characters keeps 200 and gains `-` plus a base-36 hash of
the path, see `encode_project_path`), and its per-folder settings under
`projects["<path>"]` in `.claude.json`. `--resume <id>` finds a transcript filed
under another folder only when exactly one folder holds it, and memory is read
from the current folder's name only. When a project folder is renamed or moved,
`ClaudeRelocator` (`packages/agents/src/claude_code/relocation.rs`, registered as the provider's
relocator) moves that directory — never copies it — for the project folder and
for every conversation worktree kept inside it, and re-keys the `.claude.json`
entries of the folder and its subfolders, in the service's configuration
directory and every profile's. Entries the new folder already has stay where
they are and are reported; a change of letter case alone renames the directory.

