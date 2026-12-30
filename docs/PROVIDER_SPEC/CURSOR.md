# Provider status — Cursor

Status of the Cursor provider against [`FEATURES.md`](./FEATURES.md).

Cursor ships as an **official marketplace provider plugin**: a Rust ACP v1
connector whose source lives in `plugins/providers/cursor/`. The service, desktop
app, and SDK crates contain no Cursor code. The workspace access default uses the provider-neutral
`provider_access_mode.cursor` key; at startup the host copies a former
`cursor_access_mode` value there once, unless the new key is already set.

The plugin installs through the generic installed-provider path: a signed
package with a descriptor, the
connector executable, and a connector-owned `icon.svg` that the runtime catalog
serves to the desktop. Cadencr runs the connector through `GenericAcpAdapter`. Nothing in shared host
code branches on the `cursor` id.

## Install

1. Install and authenticate the Cursor Agent CLI:

   ```bash
   curl https://cursor.com/install -fsS | bash
   agent login
   ```

2. Install **Cursor** from the Cadencr marketplace (**Providers**), then restart
   Cadencr when prompted.

The connector finds and launches `agent acp` itself. Credentials stay with the
Cursor CLI. Cadencr does not collect or broker them.

## Connector-owned translation

The connector speaks the Cursor CLI's ACP dialect (including the `cursor/*`
extension methods) and presents standard ACP v1 to Cadencr. All Cursor-specific
behavior lives in the connector:

- **Model discovery and companion folding.** The connector answers the host's
  pre-session model discovery from `agent models`. It advertises
  `clientCapabilities._meta.parameterizedModelPicker` to Cursor and folds
  Cursor's variant ids and companion options (`fast`, thought level) into a base
  model plus standard ACP session config options. Cursor replaces the companion
  set when the base model changes, so the connector re-resolves companions from
  the model-change response.
- **Modes through `_meta.cadencr.permissionMode`.** Cursor's own `mode` select
  (`category: "mode"`) passes through with each known value mapped:
  `agent` → `default` (primary edit mode), `plan` → `plan`, `ask` → `ask`.
  The cold `models` output carries the same select, so the host catalog and
  live snapshots agree.
- **Access mode as a synthetic config option.** Cursor ACP has no approval-mode
  config option, so the connector advertises its own `access` select, marked
  `_meta.cadencr.role: "access_mode"`: **Default** (`default`,
  `--sandbox enabled`), **Full Access** (`full_access` → `fullAccess`,
  `--force --sandbox disabled`), or **Auto Review** (`auto_review` →
  `autoReview`, `--auto-review --sandbox enabled`), each value carrying
  `_meta.cadencr.accessMode`; the cold `models` output carries it too. A change
  that alters launch flags restarts the Cursor CLI and restores the
  conversation with `session/load`. Cursor saves a new conversation only when
  its first prompt runs, so a switch into Full Access before that prompt is
  deferred: the connector answers that turn's permission requests
  `allow_once` (sandbox still on) and restarts with Full Access before
  answering the turn. Leaving Full Access before a new conversation's first
  prompt is refused with an error.
- **Auto Review preflight.** Cursor's ACP bootstrap does not yet honor
  `--auto-review`, so the connector answers `allow_once` for a plain shell
  allowlist miss. A request that carries a stronger reason (parser, sandbox,
  blocklist, delete protection, hook, or team policy) stays interactive. The connector checks Cursor’s native MCP inventory when
  opening or restoring a session. After Cursor confirms setup, Cadencr can
  approve an eligible tool once. An unavailable inventory or a conflicting
  server name leaves the request with Cursor’s normal permission flow. Within
  one connector process, one `agent mcp list` per folder is reused for a
  minute while neither the project's nor the user's `.cursor/mcp.json`
  changes (a Full Access restart reloads the session without listing again);
  a failed listing is not reused. Cadencr starts one connector per session, so
  each new session still lists once.
- **`cursor/*` extensions mapped to standard ACP:**

  | Cursor method           | What Cadencr receives                                                                                                                                      |
  | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `cursor/update_todos`   | Standard ACP `plan` session updates, rendered as the todo list.                                                                                            |
  | `cursor/ask_question`   | A `session/request_permission` for an `AskUserQuestion` tool call. The host returns the user's answers in the selected option's `_meta.updatedInput`.      |
  | `cursor/create_plan`    | A `session/request_permission` for an `ExitPlanMode` tool call, which opens Cadencr's plan gate. Feedback uses the same `_meta.updatedInput` convention.   |
  | `cursor/task`           | A standard tool call carrying the sub-agent metadata. A task Cursor reports as `rawOutput.isBackground` gets `_meta.cadencr.subagent: {background: true}`. |
  | `cursor/generate_image` | A standard tool call preserving the generated-image payload.                                                                                               |

- **Host integration.** `host-integration --format cadencr-host-integration-v1`
  declares `worktreeConfigPaths` (`.cursor/rules`, `.cursor/commands`,
  `.cursor/skills`, `.cursor/mcp.json`, `.cursor/cli.json`),
  `excludeLauncherPorts`, `manualUpdateChecks` and `conversationHistory`. It declares no
  `compactCommand`: Cursor Agent 2026.10.22's ACP server has no compaction
  command (`/compress` and `/summarize` are interactive-TUI only; over ACP
  `/compress` is an ordinary prompt). It declares no `resumeCommand`: ACP
  sessions live in `~/.cursor/acp-sessions/<id>`, apart from interactive
  chats, and `agent --resume <ACP session id>` opens an empty chat instead of
  the conversation.
- **Slash commands.** `slash-commands --format cadencr-slash-commands-v1`
  rebuilds, without starting `agent acp`, the list Cursor Agent 2026.10.22's
  ACP server sends in `available_commands_update` (its `custom-commands.ts`
  loader, read from the CLI bundle and checked against live frames):
  `copy-request-id`; `.claude/commands/*.md` and `.cursor/commands/*.md` of the
  project root (nearest ancestor with `.git`, else the cwd), then the same
  under `~` — title = first line's heading or text, description
  `<title> (project)` / `(user)`, a later file with the same name replacing an
  earlier one in place; then skills (`SKILL.md`, recursive) of
  `~/.cursor/skills-cursor`, the project's `.cursor`, `.claude`, `.codex`,
  `.grok`, `.agents` `skills/`, then the same under `~`, with
  `(builtin skill)` / `(project skill)` / `(user skill)` suffixes, the folder
  name as id, `user-invocable: false` and non-CLI `metadata.surfaces` hidden.
  Server-side entries aside, the result matches Cursor's own list in name,
  description and order. The proxy
  applies the same normalization to live `available_commands_update` frames:
  names with whitespace (listed by Cursor but not invocable) are dropped,
  duplicate names (a command and a skill called alike) keep the first entry,
  and skills get `_meta.cadencr.kind: "skill"`.
- **Saved conversations.** `conversations list|read --format
  cadencr-conversations-v1` reads Cursor's own files, without starting the CLI or
  changing them: the chats of the interactive CLI (`chats/`) and the ACP sessions
  (`acp-sessions/`) of the requested folders, without sub-agents. Cursor's
  `session/list` knows the latter only, and so does `session/load`: when Cadencr
  reopens a chat, the connector first copies its store to `acp-sessions/` under
  the same id, and Cursor continues it with its context. The chat itself stays
  as it was. See the
  [connector's README](../../plugins/providers/cursor/README.md#saved-conversations).
- **Sub-agents.** The connector negotiates Cursor's
  `clientCapabilities.subagents`: the child's tool calls reach Cadencr nested
  under the launching `Agent` call (`parentToolCallId`), and a background
  run's end (`subagent_state_update`) finishes it with
  `_meta.cadencr.subagent.status` and the child's last text as summary. With
  this capability Cursor holds the turn open until background runs finish,
  then adds a summary message.
- **Plan follow-up inside the same turn.** After the user accepts a plan, the
  connector switches Cursor from `plan` to `agent` mode and sends the execution
  follow-up within the same ACP prompt turn. Cadencr does not need a
  provider-specific post-approval step.

## Status matrix

| #   | Feature                                  | Status | Notes                                                                                                                                                                                                               |
| --- | ---------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Modes: agent / plan / ask                | ✅     | The `mode` select's values carry `_meta.cadencr.permissionMode`, so the host mode chip and Shift+Tab cycle Agent → Plan → Ask, and agent-initiated switches move the chip.                                          |
| 2   | Thinking                                 | ✅     | Standard ACP `agent_thought_chunk` updates.                                                                                                                                                                         |
| 3   | Partial / streaming messages             | ✅     | Shared ACP message, thought, tool-call, and completion indexing.                                                                                                                                                    |
| 4   | Bash tool calls + outputs                | ✅     | The connector normalizes Cursor shell/terminal calls to standard ACP tool calls before they reach the host.                                                                                                         |
| 5   | Edits / Writes / Patch                   | ✅     | Standard ACP diff content and tool kinds.                                                                                                                                                                           |
| 6   | Sub-agents                               | ✅     | `cursor/task` metadata becomes a standard `Agent` tool call; the child session's tool calls nest under it live, and background runs end with Cursor's `subagent_state_update`.                                      |
| 7   | Todo                                     | ✅     | `cursor/update_todos` becomes standard ACP `plan` updates.                                                                                                                                                          |
| 8   | Thinking level changes                   | 🟡     | Thought-level companions become standard ACP config options when Cursor exposes them for the selected model.                                                                                                        |
| 9   | Model selection changes                  | ✅     | Pre-session discovery from `agent models`; live changes use the advertised config option values after companion folding.                                                                                            |
| 10  | Permissions: yes / no / always / session | ✅     | Standard `session/request_permission`. The access chip and the remembered workspace default drive the connector's `access_mode` option, applied by restarting and restoring with `session/load`.                    |
| 11  | MCP                                      | 🟡     | Runtime MCP servers pass through standard ACP session requests. The host reports connection status for its own attached servers.                                                                                    |
| 12  | Plan approval                            | ✅     | `cursor/create_plan` becomes an `ExitPlanMode` permission request. The execution follow-up runs inside the same turn.                                                                                               |
| 13  | Context usage                            | ❌     | Cursor ACP exposes no authoritative context occupancy. Nothing is guessed.                                                                                                                                          |
| 14  | Compaction                               | ❌     | Cursor's ACP server has no compaction command, so the connector declares no `compactCommand` and the host offers no `/compact` action. Typing `/compress` sends it to Cursor as an ordinary prompt.                 |
| 15  | Command + skill list                     | ✅     | `slash-commands` rebuilds Cursor's own list from the filesystem before any session (identical to live `available_commands_update` in probes); server-side team/global commands appear after the first live session. |
| 16  | Live follow-up prompt targeting          | ✅     | Follow-ups reuse the live ACP `sessionId`.                                                                                                                                                                          |
| 17  | Durable session restore                  | ✅     | `session/load` when Cursor advertises `loadSession`.                                                                                                                                                                |
| 20  | Import of saved conversations            | ✅     | `conversations` lists and reads CLI chats and ACP sessions of the project; a chat becomes loadable when it is reopened. Conversations of the Cursor editor are not covered.                                         |

Legend: ✅ implemented · 🟡 partial · ❌ missing.

## Host-side notes

- **Attachments follow the advertised prompt capabilities.** Images and PDFs
  are offered only when Cursor's `initialize` advertises `image` /
  `embeddedContext`; text-like files are always accepted.
- **CLI lookup.** The connector uses the first executable `agent` on `PATH`, then
  in the installer and well-known directories, as a shell would, and does not
  compare versions. `CADENCR_CURSOR_COMMAND` pins a specific executable.
- **Older conversations.** Conversations from the time Cursor was built in keep the
  `cursor` provider id. They resume once the plugin is installed, where Cursor's
  `session/load` still accepts the stored session id.

## Known upstream/contract limitations

1. Cursor's ACP model/config surface has changed across CLI releases. The
   connector, not Cadencr, absorbs those changes.
2. Cursor reports no context occupancy, and neither its CLI nor its ACP server
   exposes the account's usage limits: the connector does not implement
   `quota`, so they read as "unavailable".
3. Cursor's own interface has goals, but its ACP server reports none: the
   connector sends no [goal](./PROVIDER_PACKAGE.md#goals) and nothing is shown.
4. A sub-agent's own text is kept only as its summary; Cadencr shows its tool
   calls live, not its messages, and drops its own todo list and plans so they
   don't replace the parent's.
5. Composer may not emit `cursor/ask_question` for a given turn. A prompt cannot
   force an unavailable tool.
6. Native Read/Search starts omit ACP `locations` and raw arguments, so the ACP
   title is the only trustworthy description.
7. Cursor does not implement the `SessionBranching` capability for
   [Rewind & Fork](../REWIND_AND_FORK.md).
8. Team commands and Cursor's "global" commands (`(team)` / `(global)`, e.g.
   `/worktree`, `/best-of-n`, `/simplify`) come from Cursor's dashboard API,
   not the filesystem, so `slash-commands` cannot list them. Cadencr appends
   them from the last live session in that directory (in memory, per service
   process). Cursor plugin skills are not in the ACP list either (the ACP
   server loads commands without its plugin service). The connector uses name
   order where Cursor uses raw directory order, and a YAML subset where Cursor
   uses js-yaml: exotic frontmatter (anchors, flow mappings) may be read
   differently.
9. Imported messages are dated only where Cursor saved a date. Its older versions
   dated tool calls and nothing else, and no version saves the model of a message
   in a form the connector can map to its catalog.
