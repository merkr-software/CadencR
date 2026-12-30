# CadencR provider for Google Antigravity

This provider runs the Google Antigravity CLI (`agy acp`) through the
Agent Client Protocol. The Rust connector is packaged for the CadencR
Marketplace on macOS (Apple silicon and Intel) and Linux (ARM64 and x86-64).
Install and authenticate `agy` separately on the machine running CadencR.

## Set up the provider

1. Install [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli).
2. Run `agy` in a terminal and complete [Google's sign-in flow](https://antigravity.google/docs/install?tab=cli).
3. From CadencR's Marketplace, install **Google Antigravity**, then select it as
   the provider for a project conversation.

The connector searches the absolute directories on CadencR's `PATH` in order,
then checks `$HOME/.local/bin/agy`. For a Marketplace or local installation,
set `ANTIGRAVITY_CLI_PATH` in the CadencR environment to the absolute path of
an executable `agy` file. Local installations also accept the legacy
`CADENCR_ANTIGRAVITY_COMMAND` variable when `ANTIGRAVITY_CLI_PATH` is unset
or empty.

The CLI manages authentication and credentials. You can start ACP sign-in
from a terminal with `agy acp --login`. Terminal resume resolves `agy`
through the terminal's `PATH`.

## When the CLI runs

With a host that supports [passive discovery](../../../docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md#passive-model-discovery),
opening or selecting an empty draft can run the connector to locate `agy`
and read local controls. It does not start `agy`, sign in or open an ACP
session. Both the host and connector must support this behavior. Older hosts
can run account and version checks automatically.

- **Load models…** requests the account catalog (`agy models`) and checks
  `agy --version` for prompt steering. This can happen before a prompt.
- **Send** resolves the selected model or provider default, requesting the
  catalog if needed, then starts `agy acp`. ACP initialization and
  `session/new` precede delivery of the prompt. If setup is abandoned after
  session creation, closing an unprompted session can run
  `agy conversations clean --yes <id>`. Cleanup only concerns saved history.
  Continuing an existing session can also start the CLI. After **Send**,
  **Stop** during startup can interrupt the turn after prompt delivery.
- **Importing conversations** does not start `agy`. The connector reads its
  saved history, see [Conversation import](#conversation-import).
- **Check for updates** and **Update** are explicit actions. The connector
  opts out of periodic version checks.

CadencR does not set a telemetry preference for `agy`. The CLI's network
destinations, transmitted data, telemetry defaults and opt-outs have not
been verified. These triggers describe local execution only. CLI activity
may begin before ACP receives prompt text.

## Version checks

On request, CadencR's provider settings compare the installed CLI version
(`agy --version`) with the latest release. The connector reads the release
server from Google's installer (`https://antigravity.google/cli/install.sh`,
`DOWNLOAD_BASE_URL`) and the version from that server's
`manifests/<platform>.json`, both fetched with the system `curl`. Without
`curl` or a reachable release server, the check fails with that reason. A
release older than the installed CLI is never offered. Updating runs
`agy update` noninteractively, which installs only the latest release.

Saved conversation history remains available when CLI discovery fails.
CadencR keeps the saved permission mode in that case and validates it against
the provider's available modes before the next turn.

The package requires CadencR `0.16.4` or later for fixed-choice questions and
background reply status.

## Conversation controls

| Control                       | Source                                                                                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model picker                  | Choose **Load models…** to run `agy models` for the signed-in account.                                                                                                                                    |
| Thinking level and mode       | The cold catalog groups models with multiple thinking levels and reports the levels for each model. The live ACP session confirms the available choices. Some modes depend on account or sandbox support. |
| Access mode                   | Connector-owned **Access** control (**Default**, **Auto Review**, **Full Access**) with hard guardrails that applies immediately without restarting `agy acp`.                                           |
| Questions                     | CadencR displays interactive questions as single-choice prompts. If Antigravity prints a numbered question in the chat, send the chosen number as a follow-up message.                                    |
| Permissions                   | CadencR shows the scope warning supplied by Antigravity for persistent grants.                                                                                                                            |
| Context usage                 | CadencR displays context usage when Antigravity reports it through ACP.                                                                                                                                   |
| Todo list                     | With agy 1.5.16 or later, the agent's `update_steps` list shows in the composer and the sidebar. A `done` step counts as completed, a `skipped` or `failed` one stays open. Subagents' steps are omitted. |
| Usage limits                  | With `agy` `1.5.22` or later, CadencR shows what is left of the account's limits, read with `agy usage --json`. It sends no prompt. With an older `agy` they show as unavailable.                         |
| Background subagents          | The launch appears as running while the child works. Its available tool activity and final reply summary appear under the launch.                                                                         |
| Background replies            | A background completion can post a follow-up after the prompt ends. The connector waits for a quiet interval after model usage and keeps the reply open across tool steps.                                |
| Session restore               | CadencR reopens the saved Antigravity session when the CLI advertises ACP session loading.                                                                                                                |
| Terminal resume               | CadencR can open a saved session in the Antigravity terminal with `agy --conversation <session-id>`.                                                                                                      |
| Slash commands and compaction | The composer lists ACP prompt commands and invocable skills before the first message. During a session it follows the CLI’s live catalog.                                                                 |
| Workspace instructions        | The connector declares `AGENTS.md`, `GEMINI.md`, and Antigravity configuration under `.agents/` for CadencR worktrees.                                                                                    |

If `agy` exits, sends an unreadable frame, or closes a pipe asynchronously, the
connector monitors both writer pipes and answers every request still waiting on
it with a JSON-RPC error (`-32603`: `Antigravity CLI exited`, or `Antigravity
CLI connection failed`) within a bounded 1-second shutdown window before it
stops, so a prompt in flight fails instead of hanging.

Child journals and prompt receipts are read only while a child or a receipt is
pending, so an idle connection does not wake.

The session info menu reports an attached CadencR MCP server as configured
until Antigravity requests its tools, connected while that MCP connection is
open, and disconnected after its last connection closes.

With a compatible agy 1.x CLI (1.5.0 or later), pressing Enter during a turn
sends a second ACP prompt to the same session. The agent can act on it while
an earlier command is still running. The message appears at its submission
position and shows a pending receipt until Antigravity ingests it into the
session transcript (or ACP settles the request). The composer's
queue action keeps a message for the end of the turn. A new major CLI version uses the queue until
its concurrent prompt behavior has been verified.

Antigravity's ACP stream acknowledges the launch before the child finishes.
The connector matches each new launch to its child's journal using the call ID
in the launch message, including when several children start in one model step.
The card shows the latest model recorded in that child’s planner responses and
the cumulative tokens from those responses (uncached input, cache reads and output).
The conversation stays working while a dispatched child, an awaited shell
command, or a scheduled task continues after a prompt. Tasks launched with
`IsDaemon: true` can keep serving after the turn ends. A port number or a
shell command's name does not establish that intent.
After an awaited task returns, the connector keeps the turn open for the
model's follow-up. When the parent journal shows that the model already acted
on that child's final report, the child releases its hold immediately. If agy
sends no fresh model content within 60 seconds and no task or reply is active,
the connector releases the conversation.
A child that yields to a timer or background command
stays running until it resumes and finishes. When a child delegates again,
the connector correlates the nested agent's final report with its delivery
to the child. An intermediate progress message keeps the child running.
If the connector cannot find a
readable child journal within 30 seconds, it releases that child's hold on the
conversation. The card retains the last observed status until its runtime closes.

The pre-session slash menu, prompt transcript receipts, and child-journal format are verified with
`agy 1.5.14`–`1.5.15`. After the session opens, ACP supplies the live command list.
When investigating missing commands or child actions, check `agy --version`
and the connector diagnostics. An unreadable optional skill or manifest is
skipped individually. The journal determines which actions CadencR can show. Parallel calls can appear without individually
attributed results.

**Auto** uses Antigravity’s native execution policy. Antigravity approves
workspace edits, runs terminal commands in its sandbox by default, and checks
commands that need to run outside the sandbox. Risky or irreversible actions
can still require approval. Auto requires a personal account and a supported
terminal sandbox. Choose it before the first turn or during an eligible
session. When the CLI declines Auto at startup, choose **Default** or another
available mode and resend. CadencR applies the selected mode again when it
restores a session. See [Antigravity execution modes](https://antigravity.google/docs/cli/modes/).

In Auto mode, Antigravity can still request approval for an MCP tool.
The `agy 1.5.14` ACP evaluator can classify even a read-only MCP call as
`unsupported_tool` and offer a one-time allow or deny decision. In Auto, CadencR can accept this request once for a verified tool
from its own attached servers. A warning on the one-time grant goes through
Antigravity’s permission flow. Native policy also applies to `browser_evaluate`,
`browser_open_external_url`, `project_respond_gate`, and external MCP servers. See [Antigravity CLI permissions](https://antigravity.google/docs/permissions#antigravity-cli).

### Access mode and guardrails

The connector exposes a synthetic **Access** control (`Default`, `Auto Review`,
`Full Access`) without ever passing permission-bypass flags (`--dangerously-skip-permissions`,
`--yolo`, `-y`, or `yolo`/`bypassPermissions` on `--approval-mode` / `--permission-mode`)
to `agy acp` — custom provider arguments attempting to supply those flags are
rejected before spawning `agy` so Antigravity's terminal sandbox stays available
and escalated permission requests remain subject to connector guardrails. The
control switches immediately without restarting the session:

- **Default** delegates every permission decision to Antigravity's native policy
  (plus CadencR's verified attached-MCP approval in Auto mode).
- **Auto Review** auto-approves routine escalated commands (such as `gh`, `git`,
  build/test tools, read-only introspection such as `command -v`), workspace/`/tmp`
  file edits, and verified session-attached external MCP tools, while forwarding
  CadencR's own MCP servers through CadencR's host trust policy. It asks before:
  - git commands that lose work (`push --force`/`+ref`/`--delete`, `reset --hard`,
    `clean -f`, `checkout -- <file>`, `restore`, `branch -D`, `stash drop`, etc.)
    or that act on another repository;
  - writes, moves and deletions outside the workspace/`/tmp`, and tools other
    than read-only ones that run or point there;
  - reads of credentials (`~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.netrc`,
    `~/.cadencr/database`, external `.env*`), including through a glob, a
    variable or a recursive read of a parent folder;
  - `eval`, `ssh`, `tmux`, `crontab`, `launchctl` and system settings;
  - commands the guardrails do not know, and deleting the workspace itself or
    its `.git`;
  - unattached or unresolved MCP servers, Antigravity security-warned prompts,
    and Plan-mode mutations.
- **Full Access** auto-approves escalated commands, file edits, and canonical
  MCP tools while keeping the hard guardrails active.

Both modes ask when a command cannot be judged from its text:

- unknown or conflicting tool schemas, missing command/file arguments, unclosed
  quotes, excessive nesting;
- a command name, script file, deletion or write target that only the shell
  will know (`$TOOL`, `$(…)`, a glob outside the workspace/`/tmp`);
- downloaded, decoded or otherwise opaque code given to a shell or a script
  runner (`curl … | sh`, `bash <(…)`, `sh -c "$(…)"`), a file downloaded then
  run by the same command, and `| xargs rm` on names that are not a listing of
  the workspace;
- a credential read and sent by the same command
  (`cat ~/.ssh/id_rsa | curl -d @- …`);
- changes under `/usr/local`, `/opt` and `/Applications`;
- inline code (`python -c`, `node -e`, `perl -e`, heredocs) that starts
  processes, evaluates built code, or changes files this scan does not follow;
- options, settings and variables that name a program (`git -c core.pager=…`,
  `tar --to-command`, `GIT_SSH_COMMAND`, `LD_PRELOAD`), and launchers such as
  `parallel`, `script` or `busybox`.

Across both **Auto Review** and **Full Access**, hard guardrails automatically
deny (`reject_once` only when uniquely identified, falling back to `cancelled` —
never `reject_always`, with explicit feedback) privilege escalation (`sudo`,
`su`, `doas`, `pkexec`, `pfexec`, `run0`, `dzdo`, `gsudo`, `sudoedit`,
`osascript … administrator privileges`, including through wrappers, `env -S`,
control flow, substitutions, pipes, herestrings/heredocs, or inline scripts),
deleting or modifying the user's home directory, filesystem root, critical OS
paths, sensitive credential folders/files, or CadencR's production database
(`~/.cadencr/database` / `$XDG_DATA_HOME/cadencr/database`, resolving symlinks
before `..` so symlinked ancestors and descendants cannot bypass checks, via
file tools, redirects, inline scripts, `rm`, `mv`, `cp`, `install`, `tee`,
`truncate`, `sqlite3`, `dd`, `sed -i`, `find`, `rsync`, `git clean -f`, or
recursive `chmod`/`chown`), as well as disk wipes, system power commands, and
fork bombs. Interactive questions and plan approvals (`AskUserQuestion`,
`ExitPlanMode`, `ask_question`, `request_user_input`, `exit_plan_mode`,
`present_plan`, `enter_plan_mode`, `notify_user`, and `interaction_*` calls)
always remain interactive.

What the guardrails do not understand is asked about, never approved: an
unknown option of `env` or `xargs`, an unusual shell construct, a command too
long to judge within a second.

The guardrails read the command, not what it runs. A script file, a `make`
target or a package script is approved without its content being inspected, so
in **Full Access** an agent can write a script and run it. They reduce
accidents and obvious abuse; Antigravity's sandbox and your review remain the
protection against hostile code.

Guardrails apply to every `session/request_permission` request emitted by
`agy acp`. In Antigravity's native **Auto** mode, Antigravity's own classifier
evaluates `BypassSandbox` commands first and can execute commands it considers
safe without sending a permission request over ACP; pairing **Auto Review** or
**Full Access** with native **Default** or **Accept edits** routes every
command through the connector's local guardrails instead.

When the connector launches inside a linked Git worktree, a separated gitdir or
submodule with a reciprocal `core.worktree` entry, or a subdirectory of a Git
repository whose `.git` metadata lives outside the launch `cwd`, it validates
the Git metadata structure (including the reciprocal worktree pointer) and
passes `--add-dir <dir>` for the enclosing common Git directory to `agy acp` so
Git operations work inside Antigravity's sandbox without needing sandbox bypass
approvals. Incomplete or unrelated Git-shaped directories, `/`, top-level OS
roots, `$HOME`, and ancestors of `$HOME` are never added. The whole common Git directory becomes
writable in the sandbox, including its `hooks/` and `config`, which Git runs or
reads for every worktree of the repository.

## Conversation import

A CadencR version that imports conversations from provider plugins can offer
those `agy` saved for a project. The connector reads them from
`~/.gemini/antigravity-cli`, without starting `agy` or sending a prompt:

| Command                                          | Reads                                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `conversations list --cwd <path>...`             | `conversation_summaries.db`, plus the first and last records of each transcript for dates and model |
| `conversations read --cwd <path> --session <id>` | `brain/<id>/.system_generated/logs/transcript_full.jsonl`                                           |

Both also take `--format cadencr-conversations-v1`. The database is opened
read-only and can be read while `agy` runs.

- The list follows `session/list` of `agy acp`: conversations whose first
  workspace is that folder, not one inside it, without subagents, empty conversations and
  `agy -p` runs.
- A conversation whose transcript is missing or unreadable is skipped, and
  the reason is written to the connector's diagnostics.
- Prompts are shown without the context `agy` adds to them, and tools have the
  names and inputs of a live session. A call without a saved result stays a
  call. Images and system notices are not imported.
- The listed ID reopens the conversation in CadencR and with
  `agy --conversation <session-id>`.

The format was checked with `agy` `1.6.5`.

## Build and test

From the repository root, with the pinned Node.js and Rust toolchains and
Python 3 installed:

```sh
pnpm run check:plugin:antigravity
pnpm run test:plugin:antigravity
pnpm run build:plugin:antigravity
pnpm run package:plugin:antigravity --directory /absolute/new/antigravity-payload
```

The integration tests exercise ACP against a scripted `agy`. The package
command builds the host-native release executable and stages `bin/provider`,
`README.md`, `LICENSE`, and `icon.svg`, with a sibling `SHA256SUMS` file.
The executable and staged output are generated files.

## Marketplace release

The [native build workflow](../../../.github/workflows/cursor-provider-build.yml)
builds the four declared targets, runs the scripted integration tests against
each exact distribution executable, and produces the canonical archives,
`package.json`, `submission.json`, and a release request using the pinned
CadencR CLI. Its evidence covers the scripted connector contract. Real CLI
sign-in, hosted model calls, and installation from the signed marketplace
require separate verification.

1. Once the reviewed source is on `main`, bind
   `plugins/provider-antigravity/v0.1.0` to that exact commit. The tag starts
   **Build and qualify native provider release artifacts**. To run the build
   manually, select `provider: antigravity` and a ref at the same commit.
2. Dispatch **Publish a qualified native provider connector** from `main`
   with `provider: antigravity`, the source commit, the successful native
   build run, and sixty-four zeros for `request_sha256`.
3. Review the assembled archives and marketplace documents. Dispatch again
   with the inspected request digest and obtain the existing protected
   environment approval. The workflow reconstructs the exact request before
   publishing the GitHub assets.
4. Submit the generated package and submission documents through the CadencR
   [registry contribution flow](../../../tooling/marketplace-registry/AUTHORING.md).
   After catalog signing and admission, verify managed installation and a real
   authenticated turn on the declared platforms.

If the fixed-choice question support first ships in a later CadencR release,
update `min_app_version` in the package template before qualifying the source.

## Connector artwork

The provider uses the [Google Antigravity mark](https://antigravity.google/favicon.svg)
with a transparent background so CadencR can tint its silhouette in the sidebar.
Google owns the mark. The connector’s Apache-2.0 license applies to its code.
