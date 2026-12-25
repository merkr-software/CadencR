# Session lifecycle

When an agent appears stuck, first identify what ended. A window can disappear
while a turn runs. A turn can finish while the process still has work to do.

## Identity and ownership

| Lifetime     | Identity                       | Scope                                                                                                                                                                                                  |
| ------------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Conversation | `feature_id`                   | The project feature groups the workspace and its sessions. Switching conversations can [hide a mounted workspace](adr/0003-conversation-workspaces-stay-mounted.md).                                   |
| Session      | `agent_sessions.id`            | The service stores the [transcript and pending input](../packages/service/src/domain/sessions/models.rs) against this row. Its optional `runtime_session_id` lets the provider reopen its own history. |
| Turn         | Session and logical generation | One run from a prompt or autonomous start to a result, interruption or failure. [`ActiveTurnRegistry`](../packages/service/src/domain/ws_session/runtime/turns.rs) tracks its owner and interruptions. |
| Process      | OS process identity            | The service owns the interactive agent and its descendants. One process can serve multiple turns. A replacement can resume the same session.                                                           |

[`session.init`](../packages/service/src/domain/ws_session/handler/session_init.rs)
finds or creates the session and binds the viewer to the service's
[`SessionRuntimeRegistry`](../packages/service/src/domain/ws_session/runtime/registry.rs).
[`QueryState`](../packages/service/src/domain/ws_session/runtime/state.rs)
distinguishes `Pending` (configuration for launch) from `Active` (a runtime handle).
Neither tells the UI whether the agent is working.

Four modules hold the turn decisions and perform no I/O. Each registry entry owns its
[generation and interruption markers](../packages/service/src/domain/ws_session/runtime/turns/logical_turn.rs).
Each reader owns its [stream state](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_turn_state.rs)
and shares its [hold](../packages/service/src/domain/ws_session/runtime/prompt/runtime_hold.rs)
with the prompt and Stop paths. [Follow-up reservations](../packages/service/src/domain/ws_session/runtime/turns/followup_stops.rs)
synchronize their own callers. The registry serializes generation and hold changes; the code
around it owns runtime handles, durable writes, recovery, message UUIDs, sequence numbers and
viewer registration.

After authentication and upgrade, the
[connection handler](../packages/service/src/domain/ws_session/handler/connection.rs)
runs each session socket on the
[socket pump](../packages/service/src/domain/ws_session/handler/transport/socket.rs).
The handler decodes and classifies each command, dispatches it and builds replies.
The pump owns the [command lanes](../packages/service/src/domain/ws_session/handler/transport/inbound_lanes.rs),
their ordering barriers, rate limits and delivery to that socket. On disconnect
the handler releases read-only watchers before the pump drains accepted commands.
The handler then detaches the viewer. Revoking a remote device cancels an active
connection and its workers. Once a disconnected socket has begun draining,
accepted commands finish even if the caller stops waiting.

## Live status

[`SessionStatusBroadcaster`](../packages/service/src/domain/session_status/broadcaster.rs)
publishes changes and snapshots from the same book. These are the common
transitions for one session while the service is running.

```mermaid
stateDiagram-v2
    idle --> agent : Prompt or root start
    agent --> question : Gate opens
    question --> agent : Gate resolved mid-turn
    question --> idle : Last gate closed after turn
    agent --> idle : Work settles without a gate
```

- **Idle** means no busy entry. The [live book](../packages/service/src/domain/session_status/live.rs)
  tracks subagent counts separately, even for idle sessions. At boot,
  [`derive_status_from_db`](../packages/service/src/domain/session_status.rs)
  checks pending questions first, then permissions, then `running`. Other rows map to idle.
- **Agent** means the session is working. Leaving idle starts the turn clock.
  Steering preserves it and gates accrue waiting time. [Transition rules](../packages/service/src/domain/session_status/transition.rs)
  prevent trailing deltas from reviving an idle session or answering a gate.
- **Question** covers permission requests and questions. A nonblocking question
  can outlast the turn. Match the request ID so a late answer cannot clear a
  newer gate. [Closing a gate](../packages/service/src/domain/ws_session/handler/session_gate/close.rs)
  stops a blocked turn. Dismissing a nonblocking request lets work continue.
  [Clear the stored gate first](../packages/service/src/domain/ws_session/handler/session_gate/durable_close.rs)
  and restore the request if the runtime refuses.
  See the [gate races](../packages/service/src/domain/ws_session/handler/tests/nonblocking_gate.rs).

On desktop, use [live status across all devices](../packages/desktop/src/stores/busy-session-targets.ts)
for global controls, including sessions this window never opened. The local
[`TurnLifecycle`](../packages/desktop/src/stores/ws-turn-lifecycle.ts) describes
the loaded conversation's presentation. Apply confirmed events as described in
[ADR 0002](adr/0002-frontend-session-state-single-writer.md).

## Which result can end the turn?

1. [`stop_session`](../packages/service/src/domain/ws_session/handler/session_control/interrupt.rs)
   records a user Stop before interrupting the live turn. A prompt still
   [awaiting handoff](../packages/service/src/domain/ws_session/runtime/prompt/followup_turn.rs)
   can be withdrawn before the runtime sees it. A refused interrupt
   [undoes only that request's record](../packages/service/src/domain/ws_session/handler/session_control/interrupt/owed_resume.rs).
   Wait for the reader to confirm the end. The [watchdog](../packages/service/src/domain/ws_session/handler/session_control/interrupt/watchdog.rs)
   can terminate an unresponsive runtime if that generation is still working.
2. The [reader](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_task_event_phases.rs)
   [classifies results](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_turn_state.rs) under the generation lock.
   If A was stopped and B started before A's result,
   A's result is `Superseded`. It cannot acknowledge B's prompt or end B.
   A replacement runtime cannot consume A's interruption either.
3. A matching interrupted result or stream close settles the Stop once.
   The [durable Stop](../packages/service/src/domain/restart_continuations/user_stop.rs)
   prevents automatic recovery and allows a missing transcript marker to be
   repaired after a crash. See [interruption tests](../packages/service/src/domain/ws_session/handler/tests/stream_reader_interruption.rs).

A [failed result](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_task_completion.rs)
can flag failure on the idle event. A diagnostic alone does not end a turn.

### Background work after a result

- A [live background agent](../packages/service/src/domain/ws_session/handler/tests/stream_reader_background_agents.rs)
  can keep the session visibly working past the foreground result. The reader
  withholds the terminal event and records `ended_at` even while the row says `running`.
- A command, monitor or scheduled wake-up can keep an **idle** runtime alive.
  [`RuntimeHold`](../packages/service/src/domain/ws_session/runtime/prompt/runtime_hold.rs)
  protects it. The reader [records the expected follow-up](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_background_work.rs)
  in `agent_background_work` so a restart can find it between turns. While
  a parent waits for the agent's reply, the record stays until that reply is
  sent: a restart resumes the agent for it even when its resume turn is late.
- Work that settles while a turn is still running owes a resume turn only if
  that turn did not take its notice in. Claude Code feeds each settled task's
  notice to the running turn at its next step and then opens no turn of its
  own, so the Claude adapter reports how many such notices a turn took in. A
  monitor's event lines reach the turn as notices too, without a status, and
  do not count. A reply waiting on a resume turn that the provider has not
  opened five minutes after the work settled is sent as `completed`. Once the
  provider has taken in the notice that opens that turn, the reply waits for
  it, even before the turn is announced (Claude Code announces each model
  request, which counts as the turn's start). No deferred reply waits more
  than two hours: it is then sent as a partial update.

## Prompt queue

Sending now can steer the current turn. The [session queue](../packages/service/src/domain/prompt_queue.rs)
holds messages for a later turn. Compaction can also [defer eligible input](../packages/service/src/domain/prompt_queue/acceptance.rs)
by message UUID. [Automatic delivery](../packages/service/src/domain/prompt_queue/delivery.rs)
serializes the idle check and claim per session. It checks live status, input
policy, persisted running state and gates. Only one delivery can be in flight.
User prompts take priority, oldest first within each origin. The service checks
again after delivery because a short turn can
[finish before its acknowledgement](../packages/service/tests/codex_prompt_queue/scenarios.rs).

A plain Stop leaves queued user prompts waiting. **Reject & Stop** on a blocking
gate [allows the queue to advance](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_after_turn.rs)
once that turn ends. The [idle sweep](../packages/service/src/domain/prompt_queue/sweep.rs)
can still deliver messages from other agents. A session stopped on Quit
[blocks automatic delivery from both origins](../packages/service/src/domain/prompt_queue/store.rs)
until a new user message follows the quit marker.

## Disconnection, sleep and unexpected exit

- **Viewer lost.** The service keeps reading and persisting output. Reconnect
  [rebinds the same runtime](../packages/service/src/domain/ws_session/handler/tests/runtime_ownership.rs)
  if available and [catches up history](../packages/desktop/src/stores/ws-session-resync.ts).
  Retrying history [must not resend commands](../packages/desktop/src/stores/ws-session-reconnect.test.ts).
  [Idle retirement](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_idle.rs)
  requires no viewers, a completed turn, no running work, gate, hold or delivery.
  It saves the resume point and returns the handle to `Pending`.
- **OS sleep.** [Electron power events](../packages/desktop/src/hooks/usePowerEvents.ts)
  request suspension of working and gated sessions. The [service](../packages/service/src/domain/ws_session/handler/session_control/power.rs)
  reads the resume ID before interrupting. A refused pause leaves the gate open.
  Wake reconnects clients. The resume acknowledgement itself launches no process.
- **Agent lost, service alive.** The [reader](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_task_lifecycle.rs)
  handles intentional interruption and shutdown before unexpected exit. A process
  exit mid-turn or a transient error that persists after provider retries can trigger a
  [live continuation](../packages/service/src/domain/restart_continuations/live.rs).
  A [newer prompt or Stop](../packages/service/src/domain/ws_session/runtime/prompt/resume_admission.rs)
  supersedes it. [Death before the turn starts](../packages/service/src/domain/ws_session/handler/tests/stream_reader_live_resume.rs)
  surfaces the error.

## Desktop exit and service restart

Electron main [decides whether closing quits](../packages/desktop/electron/main/close-coordinator.ts).
On macOS, closing the main window leaves the app and agents running in the Dock.
On Linux it requests Quit. The renderer [lists active work](../packages/desktop/src/hooks/useAppClose.ts)
and [offers resume when enabled](../packages/desktop/src/components/AppCloseDialog.tsx).
If it cannot answer, main requests resume, subject to the same eligibility checks.

| Event                             | Process handling                                                                                                                                                                                                 | At the next service start                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Live Quit, resume selected        | [`stop_active_work`](../packages/service/src/domain/restart_continuations/dev_quit.rs) blocks launches, saves the decision, closes runtimes and verifies shutdown.                                               | Every working agent is a candidate, background work included.          |
| Live Quit, stop selected          | Same shutdown checks. A [failed preparation](../packages/desktop/electron/main/shutdown-intent.ts) leaves the app open for retry.                                                                                | Neither interrupted turns nor background work resumes after a restart. |
| Quit after packaged service death | [Electron records the quit](../packages/desktop/electron/main/sidecar-quit-cleanup.ts) for that service epoch and runs [cleanup without starting the server](../packages/service/tests/desktop_quit_cleanup.rs). | A confirmed quit vetoes pending resumes for both kinds.                |
| Update, dev rebuild or crash      | [`begin_shutdown`](../packages/service/src/domain/restart_continuations/capture.rs) captures work before teardown. Startup captures leftovers after a crash.                                                     | Both kinds can qualify unless a recorded stop applies.                 |

In development the watcher owns the service. [`createDevSidecarHandle`](../packages/desktop/electron/main/sidecar.ts)
requests live cleanup but leaves the service running. Reopening the window
does not run startup recovery. In a packaged build [Electron owns the sidecar](../packages/desktop/electron/main/packaged-service.ts),
stops it on quit and [offers a manual restart](../packages/desktop/electron/main/service-supervisor.test.ts)
after unexpected exit.

### Recovery order

1. Under the database lock, [startup](../packages/service/src/startup/recovery.rs)
   reconciles the quit journal and checks the [process ownership journal](../packages/service/src/domain/agents/process_sessions/journal.rs).
   Recovery must verify that the previous service's agents have stopped. The OS
   can reuse a PID. [Process identity](../packages/process/src/process_table/owned_session.rs)
   uses kernel process generations and audit tokens on macOS, `/proc` and pidfds on Linux.
2. [Capture](../packages/service/src/domain/restart_continuations/store.rs)
   distinguishes unfinished top-level agent turns from recorded background work.
   It excludes user-stopped work and does not treat a managed shell command as
   an agent turn. Capture and status reset commit together.
3. [Service startup](../packages/service/src/startup.rs) restores live status and
   [schedules recovery](../packages/service/src/startup/background.rs) before binding
   the local listener. The [startup pass](../packages/service/src/domain/restart_continuations/startup.rs)
   skips sessions already running and turns already finished, marks interrupted work and
   [clears dead gates](../packages/service/src/domain/restart_continuations/gates.rs).
   [Eligibility](../packages/service/src/domain/restart_continuations/eligibility.rs)
   requires resume intent, an unarchived conversation, `agent_restart_resume_enabled`
   (on by default) and a provider resume ID. The loop guard limits repeated
   crash recoveries. Graceful restarts do not count toward that limit.
4. The service records the decision before dispatching a [system-generated continuation](../packages/service/src/domain/restart_continuations/message.rs)
   with a stable message UUID. It asks the agent to check interrupted work and
   ask again for lost input. For background work it names the tasks that were
   stopped, as the provider described them when the work was recorded. The
   startup report distinguishes resumed, skipped and failed attempts.

An agent waiting on another agent's report (`reply: on_turn_end`,
`follow.completion`) is not resumed for that wait: its reply wait stays armed
in the database, and the resumed agent's turns answer it. When that agent is
not resumed (stopped on quit, skipped or failed), the wait stays armed until
its next turn ends. The two-hour ceiling of a reply deferred for background
work counts only while that agent's runtime runs: it starts at the first
result that deferred the reply in that runtime, so the time Cadencr stays
closed never expires it.

See [Desktop session WebSockets](DESKTOP_WEBSOCKETS.md) for transport ordering
and [provider capabilities](PROVIDER_SPEC/FEATURES.md) for provider-specific restore support.
