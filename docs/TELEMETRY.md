# Privacy and telemetry

CadencR remains local-first. **Diagnostics and usage analytics are separate opt-ins,
both off by default.** Open **Settings → About Cadencr → Privacy and telemetry**
to change them, inspect the payload examples and delivery status, or reset the
random installation identity. Existing installations also start with both off.

Starting with v0.16.0, existing installations must make an explicit decision
about detailed telemetry on first launch. New installations make the same decision
during onboarding; skipping onboarding still requires that step. Enable diagnostics
& usage, Customize, and Decline detailed telemetry are available, and declining
permits normal use. A separate
persisted decision marker distinguishes a recorded refusal from preferences
that have never been presented. Later launches do not ask again after a saved
decision. Identity resets preserve the decision.

The independent **monthly audience counter** defaults on when PostHog is
configured and runs even before the detailed telemetry decision is saved.
Accepting or declining detailed telemetry leaves the counter's existing setting
unchanged. Customize exposes only diagnostics and detailed usage analytics;
the counter has its own switch in **Settings → About → Privacy and telemetry**.
All three settings remain available there. No detailed telemetry decision is
inferred from a missing preference, a monthly count, or skipping onboarding.
Detailed decisions update only their two options, preserving the current counter
setting even if it changed while the decision was open.

The Rust service owns category preferences and all remote delivery. The renderer
and Electron main pass only validated diagnostics to that service. Missing or
invalid configuration means no delivery for that category, even when enabled.

## Data sent

| Category         | Destination | Allowlisted data                                                                                                                                                                                          |
| ---------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diagnostics      | Sentry      | Fixed failure category, timestamp and event ID, random installation ID, release, OS family, architecture, process, schema version; optional packaged app frame filename/line/column, CadencR service source line, renderer build ID; for a `service_git` failure of one of the service's captured Git runners, the Git subcommand name from a fixed allowlist (`other` for an unlisted one); for a `service_database` or `service_database_busy` failure, the kind of database failure from a fixed list |
| Usage analytics  | PostHog     | Fixed event name, timestamp, random installation ID, release, OS family, architecture, process and schema version; `turn_completed` also has fixed outcome, provider, actor and duration bucket values    |
| Monthly audience | PostHog     | One `active_installation_monthly` event per UTC calendar month and installation, with a fresh event-only distinct ID and privacy controls; no persistent installation ID or other app metadata            |

The installation ID is pseudonymous, not an account identity. It is created
locally when diagnostics or detailed usage is first enabled and persists in global settings.
Resetting it changes future events; it does not delete events already held by a
vendor. Switching a category off stops future delivery. Pending events are
discarded and in-flight requests are cancelled; a request already received by a
vendor cannot be recalled.

Remote payloads exclude prompts, completions, your code, conversation text or IDs,
project names or paths, Git remotes, terminal output, tool arguments, credentials,
raw errors, arbitrary properties, breadcrumbs, log dumps and session replay.
There is no automatic click/page capture, tracing, profiling, person-profile
creation, feature-flag fetching or replay integration. Payloads disable PostHog
geolocation and replace IP fields with `0.0.0.0`; vendors still receive the
network connection and can process its source IP under their own policies.

### Minimal monthly audience measurement

The local desktop calls the local service activity endpoint while in use. The
service checks the independent audience switch and durably claims the current
UTC month before making a single bounded HTTP attempt directly to PostHog. It
stores only the last claimed month for this counter, with no identifier used
across months or shared with diagnostics and detailed analytics. The PostHog API
requires a `distinct_id`; this channel generates a fresh random value for each
attempt and disables person profiles and geolocation. There is no relay or
additional hosting requirement, and no cookieless fingerprinting SDK.

In PostHog, create a Trends insight for `active_installation_monthly`, aggregate
by **Total count**, and group by calendar month using **UTC** as the chart/project
timezone, matching the local month claim. This estimates active
installations, not unique people, retention, or a rolling 30-day user count.
Reinstalls and multiple computers may count more than once. Offline operation,
blocked requests, process termination and failed attempts can undercount; the
client deliberately does not retry a claimed month. PostHog uses receipt time,
so network delays across a UTC month boundary can also shift a count to the next
month. Identity reset, disabling
and re-enabling, or restarting do not create a second attempt for that month.
Delivery failure is a current-process status; after a restart, Ready indicates
configuration, not proof that the month's event arrived.

PostHog receives individual network connections for this channel. Suppressing
IP fields and geolocation does not hide the source IP from its infrastructure.
This implementation does not establish a consent exemption: before distributing
a build with this counter enabled by default, assess the applicable audience
measurement exemption, vendor processing and retention, and relevant countries.
See the [CNIL audience measurement criteria](https://www.cnil.fr/fr/cookies-solutions-pour-les-outils-de-mesure-daudience).
The app explains the counter and lets users disable it at any time.

### Usage event allowlist

| Event                  | Trigger                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_session_started`  | Once per service run after usage consent is enabled                                                                                                                    |
| `project_added`        | A project is successfully added                                                                                                                                        |
| `provider_ready`       | First provider catalog response with an available provider after opting in, once per service run                                                                       |
| `first_turn_completed` | First successful turn after enabling usage, once per installation identity                                                                                             |
| `turn_completed`       | Turn ends; `outcome` is `completed`, `failed` or `interrupted`; provider is a built-in registry identifier or `custom`, actor is `unknown`, duration is a fixed bucket |

Turn duration buckets are `under_one_second`, `under_ten_seconds`,
`under_one_minute`, `under_five_minutes` and `five_minutes_or_more`. Actor remains
`unknown` in this MVP; human and agent turns cannot be distinguished.

These events support opted-in active-installation counts, project/provider/first
turn activation, and turn outcomes. They do not measure all users, historical
activity, model choice, tokens, cost, prompts or individual feature clicks.

### Diagnostic category allowlist

- Renderer: `react_boundary`, `renderer_unhandled_error`,
  `renderer_unhandled_rejection`, `renderer_recoverable`.
- Electron: `electron_main` and `renderer_process_exit`. The accepted
  `electron_preload` and `service_process_exit` categories have no capture hooks
  in this MVP.
- Service: `service_internal`, `service_database`, `service_database_busy`,
  `service_git`, `service_panic`.

`service_git` covers Git that could not run or produced unexpected output
(`GIT_COMMAND_ERROR`) and refusals Git did not explain with a stable code
(`GIT_COMMAND_FAILED`). Refusals with their own code (a folder in no repository,
an unsafe repository, conflicts, unknown refs, rejected pushes…) are the user's
to act on and are not sent. When the failure came from one of the service's
captured Git runners (`shared::git_cli`, `git_output_error` included), the event
carries a `git_subcommand` tag: a Git command name from a fixed list in the
service (`status`, `diff`, `rev-parse`, `worktree`…), `other` for anything else
(an alias, for instance). Global options are skipped to find it; no argument,
path, branch name or Git output is sent. Failures built directly with
`AppError::git_command` or `AppError::git_rejected`, and the refusal of a
linked checkout whose marker is gone, carry no such tag.

`service_database_busy` covers a database that stayed busy or locked, or a
connection pool that timed out: the retryable `DATABASE_BUSY` (503).
`service_database` covers every other unexpected database failure
(`DATABASE_ERROR`). A uniqueness or foreign-key rejection is the user's data
conflict (`CONSTRAINT_VIOLATION`) and is not sent. Both categories carry a
`database_failure` tag whose value comes from fixed lists in the service
(`src/error/database/failure.rs`):

- for an error SQLite returned, the name of its primary result code
  (`SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_IOERR`, `SQLITE_CORRUPT`,
  `SQLITE_FULL`, `SQLITE_READONLY`, `SQLITE_CONSTRAINT`…); an extended code
  such as `SQLITE_BUSY_SNAPSHOT` reads as its primary code;
- for another driver failure, the `sqlx` error kind (`pool_timed_out`,
  `pool_closed`, `io`, `protocol`, `row_not_found`, `column_not_found`,
  `column_decode`, `decode`, `worker_crashed`, `migrate`…);
- `app` for a failure CadencR found itself and described in its own message
  (an update that matched no row, stored data it could not read);
- `other` for anything else.

The driver's message, SQL text, table and column names, values and paths are
never sent.

The category replaces the raw exception message. JavaScript frames retain only
packaged `assets/<bundle>.js`, `main/index.js` or `preload/index.js` with numeric
positions. Frames from user files, URLs, custom tabs and provider output are
excluded. Service locations refer only to CadencR source files (`src/…`). Local browser-only development reports send no stack frames because they lack
the trusted packaged bundle manifest. Paired remote devices cannot read or
change consent or ingest diagnostics; manage telemetry on the host desktop.
Host consent still governs service-side usage events from operations initiated
remotely. Electron main capture is best effort through its uncaught
exception monitor; startup and service-down recovery remain local.

### Which diagnostics can include frames?

| Capture source | Available location data |
| --- | --- |
| Renderer `Error` (including another JavaScript realm) | Bounded V8 stack frames whose local `assets/<bundle>.js` name matches the installed build allowlist; oldest frame first for Sentry. |
| Renderer `ErrorEvent` without usable stack frames | Its filename, line and column, only when they identify an allowlisted local bundle with valid positive positions. This also covers thrown primitives. |
| `ResizeObserver loop` notifications (the exact messages listed in [renderer diagnostics](./RENDERER_DIAGNOSTICS.md)) | Not sent. The browser emits them without a location; they stay in local reports only. |
| Other browser notifications without a location, string promise rejections, process exits | Category only. No synthetic capture-site stack is added. |
| `service_internal`, `service_database`, `service_database_busy`, `service_git` | One frame: the CadencR source line that built the `AppError`, or the `?` that converted a database error. Constructors such as `AppError::internal` are `#[track_caller]`; no native backtrace or function name. The `shared::git_cli` runners whose failures are reported capture their caller's line before their future starts, so a Git failure reports the line that ran Git; other shared async helpers report their own line. Sentry groups these events by category and source file, so moving lines does not split an issue. |
| `service_panic` | A curated CadencR source location when available, not a native backtrace. |

The renderer fallback never uses the page URL of a rejection or React report as
an error location. Remote URLs, query strings, fragments, eval frames, unlisted
files and invalid positions are excluded. Function names, error messages and
source snippets are not sent. A missing or unreadable bundle allowlist still
fails closed. Browser-only development still sends no frames.

The generic exception value `Cadencr diagnostic` is intentional privacy filtering.
A missing Sentry stack does not by itself imply a source-map upload failure:
source maps can only resolve frames already present in the event. Events with no
usable location omit `stacktrace` entirely. Previously ingested category-only
events cannot recover their original stack from uploaded maps.

## Delivery and limits

- For diagnostics and detailed usage, a bounded memory queue holds at most 32 events; there is no disk backlog or
  retry loop. Queued events expire after 30 seconds. Events can be dropped under load, offline, on process exit or after
  opt-out. Each HTTP attempt has a three-second timeout.
- Per service run: at most 20 diagnostics and 200 usage events. Per minute: at
  most five diagnostics and 30 usage events. Restarting resets these limits;
  these are local volume guards, not organization-wide billing guarantees.
- Settings reports disabled, not configured, ready or delivery failed for each
  category. Ready means configured and enabled, not confirmed vendor ingestion.
- No native crash handler, minidumps, core dumps or native symbol uploads are
  installed. A killed process, blocked event loop or service failure may prevent
  capture. If the service is unavailable, Electron cannot upload through it.
- Existing local diagnostic reports are separate. They can include raw error
  text and remain local until manually shared; they are never uploaded as a
  telemetry payload. See [renderer diagnostics](./RENDERER_DIAGNOSTICS.md) and
  the [local service log](#local-service-log).

## Local service log

Diagnostics carry no message, so the explanation of a service event is in a
local file: the service keeps a filtered subset of its console output (below)
with UTC timestamps and no colors, plus any panic and the error that stopped
it. A failed request appears as `request failed` or `request rejected` with its
code and error text. The file is **never uploaded**, whatever the telemetry
settings; it stays on the machine until you share it yourself.
**Settings → About → Privacy and telemetry** shows where it is, or why this run
keeps none.

### What the file can contain

The file keeps information, warning and error lines from the console. The
default filter is `cadencr_service=info,cadencr_host=info,cadencr_agent_api=info,cadencr_claude_code=info,cadencr_codex=info,cadencr_opencode=info,cadencr_acp=info,cadencr_acp_runtime=info,cadencr_process=info,cadencr_session_transport=info`.
`RUST_LOG` can add or remove crates. Lines can include error text (database,
Git, agent CLI and LSP server errors, which can quote paths, command output, an
agent CLI's stderr when it exits abnormally and an LSP server's error lines),
project, worktree and file paths, command names, provider, model and MCP server
names, session and feature IDs, prompt lengths and timings.

It never contains debug or trace output, whatever `RUST_LOG` makes the console
show, nor the events that carry the user's words or raw provider messages: the
JSON an SDK writes to an agent CLI's stdin (prompts, tool input, images), a raw
field or line an SDK received and could not read (the error names its kind or
size instead), an ACP agent's stderr, and any event with a `prompt` field. Those
stay on the console, which is not written to disk.

**Contributors:** never log raw user or provider content (prompts, replies,
tool input, payloads, lines read from an agent) at info or above, in the message
or in an error's text; log a size or a kind, and the content at debug if it
helps.

| Service run                                                        | File                                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| Installed app or `cadencr serve`, macOS                            | `~/.cadencr/cache/logs/service.log`                                                           |
| Installed app or `cadencr serve`, Linux                            | `$XDG_CACHE_HOME/cadencr/logs/service.log`, defaulting to `~/.cache/cadencr/logs/service.log` |
| Run with `--data-dir` (`pnpm qa:up`)                               | `<data-dir>/cache/logs/service.log`                                                           |
| Another database anywhere in the installed app's `database` folder | `<logs dir above>/databases/<its path inside that folder>/service.log`                        |
| Any other database (`pnpm dev`, a custom `--db-path`)              | `<database>.logs/service.log`, e.g. `packages/service/cadencr.local.db.logs/service.log`      |

The log never creates anything inside the installed app's `database` folder.
The installed app's file sits beside its renderer diagnostics. `service.log`
rotates by size: past 10 MiB it becomes `service.1.log`, older files shift up to
`service.4.log` and the oldest is deleted, so the log stays around 50 MiB (a
single line longer than 10 MiB is still written whole). The directory is
private to your user (`0700`, files `0600`). Each line is handed to the
operating system when it is logged, without `fsync`: a crash or a forced quit of
the service keeps everything before it, an operating system crash or power loss
may not. If `service.log`, its lock or the whole folder is deleted, the first
line logged at least a minute after the previous check recreates them (a
rotation recreates them at once); lines logged in between are lost.

Only the HTTP service keeps this file, one service per directory: a lock refuses
a second writer, after waiting a few seconds for a service that is still
exiting, and a stopping service releases it with its database. `mcp-serve` and
`check-theme` subprocesses log to stderr only. If the file cannot be opened, a
write, a rotation or a reopen fails, or another service took its folder after a
deletion, the service stops writing it for the rest of the run, reports it once
on stderr and in Settings, and keeps running with its console output alone; the
next start tries again.

## Configure your existing free projects

No CadencR account or subscription is required. Maintainers supply their own
Sentry and PostHog projects; users choose detailed telemetry consent and can
disable the independent monthly counter in the app.

| Service                                                  | Free-tier setup for an initial group of about 20 users                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Sentry Developer](https://sentry.io/pricing/)           | Select the free Developer plan: one organization member and 5,000 errors/month. App installations do not consume member seats. Keep paid billing disabled. [Developer has no pay-as-you-go budget](https://www.sentry.help/en/articles/13965037-can-i-set-up-an-on-demand-pay-as-you-go-budget-for-my-free-developer-plan). |
| [PostHog Product Analytics](https://posthog.com/pricing) | One million events/month free. Use the free plan without a card, or set the product billing limit to `$0`. Do not enable replay or other paid products for this integration.                                                                                                                                                |

Plan limits can change; confirm them in the vendor account before shipping.
CadencR cannot change or guarantee those external billing settings. Watch quotas
during the first weeks; repeated restarts or errors can still exhaust an allowance.

### Ingest configuration

Copy the Sentry project's **public DSN** and the PostHog **Project API key**
(`phc_…`, not a personal or secret API key). Use an EU PostHog project with
[`https://eu.i.posthog.com`](https://posthog.com/docs/api) as its ingest host.

| Variable                        | Purpose                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `CADENCR_SENTRY_DSN`            | Public Sentry ingest DSN; omit to disable diagnostic delivery                                             |
| `CADENCR_POSTHOG_KEY`           | Public PostHog project key; omit to disable detailed usage and monthly audience delivery                  |
| `CADENCR_POSTHOG_HOST`          | HTTPS PostHog ingest origin; defaults to `https://eu.i.posthog.com`                                       |
| `CADENCR_TELEMETRY_DEV_ENABLED` | Debug builds require the exact value `true`, in addition to category preferences and ingest configuration |

The service reads runtime environment values first and falls back to values
embedded during its Rust build. Set the three `CADENCR_*` ingest values as GitHub
repository **variables** for both desktop release workflows; they are public
ingest configuration, not administrative credentials. Empty values leave the
corresponding integration unconfigured. No ingest variables are needed in the
renderer or Electron bundles. The monthly counter uses the same PostHog key and
host; it needs no extra GitHub variable, secret, or hosted server.

For packaged local builds, `pnpm build:local` (or `pnpm build:local:linux`) fetches
these three values and the marketplace configuration from GitHub using `gh`,
validates them, then embeds the ingest configuration during compilation. All
three ingest values are required when a configuration is available. If `gh` is
absent, GitHub cannot be reached, access is denied, or no build variables are
configured, the command falls back to a build without managed marketplace or
telemetry configuration (including the monthly counter). Inherited build values
are cleared in this mode. A partial or malformed fetched configuration is rejected.
Run `pnpm build:local --check-config` to validate without compiling. See
[Packaged local builds](../CONTRIBUTING.md#packaged-local-builds) for prerequisites.

For a local development check, put values in the uncommitted service `.env`:

```dotenv
CADENCR_SENTRY_DSN=https://PUBLIC_KEY@YOUR_INGEST_HOST/PROJECT_ID
CADENCR_POSTHOG_KEY=phc_YOUR_PROJECT_KEY
CADENCR_POSTHOG_HOST=https://eu.i.posthog.com
CADENCR_TELEMETRY_DEV_ENABLED=true
```

Restart `pnpm dev`, enable only the category you are checking, then perform an
allowlisted action. Inspect the vendor's event JSON for the expected fields and
the app's delivery status. Tests can use loopback receivers with the additional
debug-only `CADENCR_TELEMETRY_ALLOW_LOCAL_TESTING=1`; release builds require HTTPS.

## Renderer source maps and release correlation

Events use release `cadencr@<app version>` and a `process` tag. Renderer diagnostics
also set Sentry `dist` to the exact renderer `buildId`, matching the retained
renderer build metadata. The existing release workflows retain the exact
renderer bundles and hidden maps in separate public diagnostics archives; maps
remain excluded from packaged renderer resources.

To opt into automatic Sentry renderer uploads, configure:

| GitHub configuration       | Value                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------- |
| Secret `SENTRY_AUTH_TOKEN` | CI upload token with `org:ci` or `project:releases` scope; never embed it in the app         |
| Variable `SENTRY_ORG`      | Sentry organization slug                                                                     |
| Variable `SENTRY_PROJECT`  | Project slug matching the ingest DSN                                                         |
| Variable `SENTRY_URL`      | Your Sentry Cloud regional API origin, e.g. `https://de.sentry.io` or `https://us.sentry.io` |

When the secret is absent, uploads are skipped. When present, incomplete
configuration or an upload failure fails that workflow step visibly. The script
uses Sentry's documented [release creation](https://docs.sentry.io/api/releases/create-a-new-release-for-an-organization/)
and [release file upload](https://docs.sentry.io/api/releases/upload-a-new-organization-release-file/)
APIs after archival, before packaging. It uploads the existing bytes without
injecting IDs or rebuilding, associates hidden maps through a `Sourcemap` header,
and uses `~/assets/<bundle>.js` to match event frames `app:///assets/<bundle>.js`.
Precompiled workers without maps are uploaded as JavaScript only and reported
in `unmapped`, without a fabricated `Sourcemap` header. Renderer entry maps
remain required, and every present map is validated before any upload.
Reruns skip identical name/distribution/checksum artifacts; conflicts fail without
overwriting or deleting existing files.

The release workflows load this standalone uploader from their immutable
workflow commit before the step receives its Sentry upload token. This lets a
reviewed workflow fix resume publication while the application checkout remains
pinned to its original release tag.

Run the same uploader manually against an existing build with the four Sentry
upload variables in the environment:

```sh
node scripts/upload-sentry-renderer-maps.mjs
```

Verify release, `dist` and bundle name against `build-info.json` before trusting
symbolication. End-to-end Sentry symbolication requires a configured real project
and a controlled error in that exact packaged build. This MVP uploads renderer
maps only; Electron main/preload and Rust native symbols are not generated or
uploaded by this workflow.
