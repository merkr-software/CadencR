# From composer to transcript

In an idle conversation with a running Agent Client Protocol (ACP) session,
type **Reply with PONG**. The agent sends `P` and `ONG` separately. To trace
the prompt and its single reply block, follow these identifiers.

- The WebSocket envelope `id` correlates a command with a reply's `ref`.
- `message_uuid` identifies the logical user message across retries and viewers.
- `message_id` orders stored rows. A streamed block carries its row ID as
  `agent_message_id` when available. The stream's `seq` counts frames separately.

The service includes the ACP adapter and stream reader. In this example,
both chunks and the result arrive within one flush interval.

```mermaid
sequenceDiagram
    participant D as Desktop
    participant S as Service
    participant DB as SQLite
    participant A as ACP agent
    D->>S: session.prompt.send
    S->>DB: Store user message
    S-->>D: session.user_message
    S->>DB: Claim dispatch
    S->>A: session/prompt
    A-->>S: session/update (P)
    S->>DB: Insert assistant text row
    S-->>D: session.message (start)
    S->>S: Buffer P
    S-->>D: session.message (delta P)
    S->>DB: Flush first delta
    A-->>S: session/update (ONG)
    S->>S: Buffer ONG
    S-->>D: session.message (delta ONG)
    A-->>S: session/prompt result
    S->>DB: Flush ONG at block stop
    S-->>D: session.message (stop)
    S-->>D: session.ended
```

## What leaves the composer

[`useAgentSendHandler`](../packages/desktop/src/components/WebSocketSessionAgentTab.tsx)
turns `/clear` into `session.clear`. A standalone `/compact` becomes
`session.compact` when the provider exposes that action. For ordinary
text the handler passes attachments and any first-prompt branch choice to `deliverPrompt`.
[`dispatchPrompt`](../packages/desktop/src/stores/ws-session-store.ts) supplies
the UUID. [`createPromptSend`](../packages/desktop/src/lib/ws-envelope.ts) puts
the server's `session_id` and text in the payload. Here `session.prompt.send`
means domain `session`, action `prompt.send`.

Before `session.initialized`, the prompt waits in memory by UUID. While the
socket is down, an unsent envelope waits by envelope ID. If delivery rejects,
the [composer restores the draft](../packages/desktop/src/components/agent-prompt-send.ts).

| What the desktop observes                                                                                      | What it establishes                                                                                            |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [`deliverPrompt` resolves](../packages/desktop/src/stores/ws-session-prompt-delivery.test.ts)                  | The socket sent the envelope. Server acceptance is still unknown.                                              |
| [`session.user_message`](../packages/service/src/domain/ws_session/runtime/prompt/user_message_delivery.rs)    | The service stored the canonical row. Sender and other viewers render the same event. Dispatch can still fail. |
| [`session.prompt_received`](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_forward.rs) | A tracked prompt has a delivery update. The service writes the state before mirroring the receipt by UUID.     |
| [`session.ended`](../packages/service/src/domain/ws_session/protocol/server.rs)                                | The turn finished. `received_prompt_message_uuids` lets viewers reconcile missed receipts.                     |

For settings such as `session.mode.set`, [`sendSessionCommand`](../packages/desktop/src/stores/ws-session-commands.ts)
tracks the reply by `ref`. The control reflects `session.mode.changed` on
success. Only the latest unsent setting of each kind waits through a
disconnect. A command such as `clear` fails offline.
The [command](../packages/service/src/domain/ws_session/protocol/session_commands.rs)
and [event](../packages/service/src/domain/ws_session/protocol/actions.rs)
tables define the wire names.

## Which runtime takes the prompt

1. On `session.init`, [`effective_selection`](../packages/service/src/domain/ws_session/handler/session_init/provider.rs)
   prefers the recorded provider, then the requested provider. Without either,
   it resolves the configured selection for the feature and working directory.
   The provider ID selects the adapter. A [busy runtime keeps its model](../packages/service/src/domain/ws_session/runtime/prompt/prompt_selection_sync.rs)
   through the turn.
2. [`handle_session_action`](../packages/service/src/domain/ws_session/handler/dispatch.rs)
   looks up the service-owned session by ID. [`handle_prompt_send`](../packages/service/src/domain/ws_session/handler/session_prompt/prompt_send_entry.rs)
   validates the request, checks for mandatory queueing and handles eligible
   `!` shell input separately. It tries the local runtime, then the registered
   turn owner, then [starts a pending session](../packages/service/src/domain/ws_session/runtime/prompt/prompt_pending.rs).
3. New and reused runtimes share [`persist_and_publish_prompt`](../packages/service/src/domain/ws_session/runtime/prompt/prompt_status.rs).
   Concurrent sends with the same UUID produce one insert and one dispatch
   winner. Here [`handle_followup_prompt`](../packages/service/src/domain/ws_session/runtime/prompt/prompt_followup.rs)
   calls `stream_input_with_delivery_order` on the existing runtime.
   [`AcpRuntimeSession::prompt_input`](../packages/acp-runtime/src/runtime/session/prompt.rs)
   converts content to ACP blocks and calls `session/prompt` with the agent's
   own session ID.

### Which capabilities apply

- **Provider.** [`AgentRuntimeAdapter::provider_capabilities`](../packages/agent-api/src/adapter/adapter_trait.rs)
  supplies fixed policy. The default workspace implementation uses it directly.
- **Workspace.** Before launch, [`GenericAcpAdapter`](../packages/service/src/domain/agents/providers/installed/adapter.rs)
  discovers models, permission and access mappings, and provisional steering
  for the selected `cwd`. Discovering a more permissive project must leave
  this one restricted. See [`check_restricted_workspace`](../packages/service/tests/installed_acp_host_conventions_test.rs).
- **Live session.** [`lock_with_capabilities`](../packages/service/src/domain/ws_session/runtime/capabilities.rs)
  uses the running query's `session_capabilities`, falling back to provider
  policy if absent. For a pending handle it probes the workspace. It rechecks
  the handle, provider, directory and runtime after awaiting discovery.
  [Installed ACP hooks](../packages/service/src/domain/agents/providers/installed/hooks.rs)
  keep the session's mode map and validate attachments against its negotiated
  [prompt capabilities](PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md#prompt-capabilities).

### A second prompt while PONG streams

Suppose the user adds **Now explain it**. The [desktop controls](../packages/desktop/src/components/WebSocketSessionControls.tsx)
prefer the session's receipt support over the catalog hint. ACP negotiates
[`promptSteering`](PROVIDER_SPEC/INSTALLED_ACP_PROVIDERS.md#steering-a-running-prompt)
at initialization and the service [publishes `session.prompt_steering`](../packages/service/src/domain/ws_session/runtime/prompt/prompt_pending/runtime_registration.rs).

- With **steering** enabled, Enter sends another prompt on the live session.
  The desktop sets `track_prompt_receipt` for this mid-turn send.
  The row starts as `pending_agent`. A matching [ACP update](../packages/acp-runtime/src/runtime/prompt_receipts.rs)
  or [successful response](../packages/acp-runtime/src/runtime/prompt_settlement.rs)
  can confirm `received_agent`. A [failed delivery](../packages/service/src/domain/ws_session/runtime/prompt/prompt_receipt.rs)
  can set `delivery_failed`. ACP steering keeps pending rows in submission order.
- Without acknowledged steering, [`useEnterOrQueue`](../packages/desktop/src/components/useAgentPromptBarController.tsx)
  puts eligible text in the **session queue** while the agent works.
  [`useQueueSend`](../packages/desktop/src/components/composer/useQueueSend.ts)
  also offers explicit queueing with Cmd/Ctrl+Enter. The [HTTP endpoint](../packages/service/src/domain/prompt_queue/routes.rs)
  `POST /api/sessions/{session_id}/prompt-queue` accepts editable text.
  [`defer_if_required`](../packages/service/src/domain/prompt_queue/acceptance.rs)
  can also queue typed WebSocket input during compaction, preserving its UUID.

The [queue UI](../packages/desktop/src/components/composer/usePromptQueue.ts)
refetches on `prompt_queue_changed`. Delivery errors stay on the queue row.
On enqueue and after a turn,
[`drain_if_idle`](../packages/service/src/domain/prompt_queue/delivery.rs)
checks for running work and open gates, then claims the next pending row
under a per-session lock. For a normal drain (`Pick::Next`),
[`claim`](../packages/service/src/domain/prompt_queue/store.rs) prioritizes
user prompts over messages from other sessions and preserves arrival order
within each group. Delivery runs outside the lock. A queued ACP
follow-up waits for submission while the response can arrive later. The
drain rechecks idle state in case the turn finished before the provider
acknowledged submission. See the [late acknowledgement regression test](../packages/service/tests/codex_prompt_queue/scenarios.rs).

## How P and ONG become one block

[`session_update_to_events`](../packages/acp-runtime/src/runtime/events/implementation.rs)
maps ACP `agent_message_chunk` updates to the [shared stream events](PROVIDER_SPEC/CAPABILITY_PROJECTION.md#3-partial--streaming-messages).
After `MessageStart`, the first text emits `ContentBlockStart`. Both
`ContentBlockDelta` events [share the same index](../packages/acp-runtime/src/runtime/events.rs)
within their stream scope. [`publish_prompt_boundary`](../packages/acp-runtime/src/runtime/prompt_settlement.rs)
emits `ContentBlockStop` for open blocks before the final result.

1. [`persist_and_forward_event`](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_task_event.rs)
   calls `persist_runtime_event_buffered` before publishing. The [text writer](../packages/service/src/domain/ws_session/persistence/stream_writer/text_blocks.rs)
   inserts the block row at start and buffers text and thinking deltas by
   scope and index. The reader publishes each delta frame **before** flushing
   due deltas. The first is due immediately. Later writes coalesce until a
   time, size or block boundary. A [paused stream also flushes](../packages/service/src/domain/ws_session/handler/tests/stream_reader_delta_flush.rs).
2. [`handleMessageBatch`](../packages/desktop/src/stores/ws-message-envelope-handler.ts)
   checks each `seq` in arrival order, then applies the block mutations together.
   [`AgentSessionStreamContent`](../packages/desktop/src/components/agent-session/AgentSessionStreamContent.tsx)
   passes the resulting blocks to `AgentStream`. See [socket ordering](DESKTOP_WEBSOCKETS.md#ordering-at-turn-boundaries),
   [ADR 0002](adr/0002-frontend-session-state-single-writer.md) for status ownership
   and [ADR 0003](adr/0003-conversation-workspaces-stay-mounted.md) for hidden viewers.

## When the viewer misses ONG

1. On reconnect, [rebind with `session.init`](../packages/desktop/src/stores/ws-session-connect.ts),
   flush unsent envelopes, then read history. A viewer joining mid-stream can
   receive a [`content_block_snapshot`](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_catch_up.rs)
   including text still buffered on the server. Tool input is not restated:
   each input delta carries its `tool_use_id` and `tool_name`, so the viewer can
   continue a call whose start it never saw.
2. [`drainResyncPages`](../packages/desktop/src/stores/ws-history-pages.ts) reads
   `GET /api/features/{featureId}/agent-state` for the session. Incremental
   reads use `after` for rows and `after_revisions` for updates to existing rows.
   [`mergeCanonicalBlocks`](../packages/desktop/src/stores/ws-user-message-reconciliation.ts)
   matches rows by UUID or database ID.
   Only a completed history read advances the [confirmed cursor](../packages/desktop/src/stores/ws-session-resync.test.ts).
   A newer live ID could skip a missing row.
3. If the next `seq` jumps forward, [`trackStreamSeq`](../packages/desktop/src/stores/ws-session-resync.ts)
   starts a read immediately and arms `tailRepairNeeded`. Deduplication alone
   can leave the existing row showing `P`. At [turn completion](../packages/desktop/src/stores/ws-envelope-turn-handlers.ts),
   `repairPersistedBlocksAfterTurn` fetches the saved transcript, replaces
   shorter content with `PONG` and restores missing children.

A storage failure can leave SQLite behind even with a healthy socket.
Live output continues with [`session.persistence_status`](../packages/service/src/domain/ws_session/runtime/prompt/stream_reader_persistence_health.rs).
The desktop [guards replacement of unsaved blocks](../packages/desktop/src/stores/ws-persistence-resync.test.ts)
until recovery is confirmed. A [history retry](../packages/desktop/src/stores/ws-session-reconnect.test.ts)
preserves the transcript and never resends the prompt. See [WebSocket recovery](DESKTOP_WEBSOCKETS.md#recovery).
