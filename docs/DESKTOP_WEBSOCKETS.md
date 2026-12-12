# Desktop session WebSockets

The renderer owns one app connection and a connection per mounted conversation.
The two can report the same turn in either order. The composition root in
[`session-integration.ts`](../packages/desktop/src/lib/session-integration.ts)
installs their effects before mounting React and releases them on teardown.

## Ownership

Modules below are relative to [the renderer stores](../packages/desktop/src/stores/).

| Concern             | Owner                                                                                                       | Contract                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Socket lifetime     | `lib/ws-lifecycle.ts` (under `src`), `session-status-connection.ts`, `ws-session-connect.ts`                | Accept callbacks only from the current socket. Replay before resync.                                                                                                 |
| App status          | `session-status-store.ts`, `session-status-reducers.ts`                                                     | The server's status book determines whether an agent is working. Reject stale updates by sequence and handle server epoch changes on snapshots.                      |
| Conversation state  | `ws-session-store.ts`, `ws-session-status-sync.ts`, `session-status-patch.ts`, `ws-turn-lifecycle.ts`       | Project confirmed status onto local turn lifecycle, gates, compact state and pending Stop. The app socket does not write conversation entries directly.              |
| Transport resources | `ws-session-transport.ts`, `ws-session-commands.ts`                                                         | Each store owns its sockets, pending requests, command timers, outbound queues, delivery trackers and buffered bursts outside observable state.                      |
| Incoming frames     | `ws-session-socket-handler.ts`, `ws-envelope-handler.ts`                                                    | Decode, order and route frames. Warnings do not settle requests. Runtime override replies also carry confirmed state.                                                |
| Live transcript     | `ws-delta-coalescer.ts`, `ws-message-envelope-handler.ts`, `ws-block-mutations.ts`                          | Process messages in arrival order, batch mutations and retain unchanged derived references.                                                                          |
| Saved transcript    | `ws-history-pages.ts`, `ws-session-resync.ts`, `ws-session-history-recovery.ts`, `ws-persistence-resync.ts` | Read pages, reconcile by identity, and expose retryable failures on the owning transcript.                                                                           |
| Presentation        | `ws-session-presentation.ts`, `lib/session-integration.ts`                                                  | The app supplies prompt effects and conversation context for repair errors. Session handlers can report failures without importing a component that reads the store. |

## Ordering at turn boundaries

1. Only `session.message` waits for a frame. A valid burst normally commits once.
   A fallback timer and the 512-payload cap bound waiting and memory when frames stop.
2. A non-message frame, a socket drop or a forced reconnect drains earlier deltas.
   Release discards the buffer. A scheduled callback can consume only its own burst.
3. Before applying an idle or question status, drain the affected conversations.
   A snapshot may omit a previously busy session to indicate idle. Build the status
   patch from the state **after all drains**, so one conversation cannot overwrite
   another's tail. Unrelated or active updates leave the batch scheduled.
4. The conversation socket's `ended` still reconciles receipts, child streams and
   any interrupted marker, even if the app socket already settled the lifecycle.

## Recovery

On reopen the app socket restores subscriptions and refreshes push-maintained
queries. A conversation replays its binding, then flushes queued envelopes in
order. Requests that timed out and commands with an unknown outcome must not
execute again. History retries do not replay commands.

A stream sequence gap starts a history read and arms a post-turn repair. A live
row ID alone cannot advance the confirmed history cursor. Reconnect and gap
reads on the same socket share work. A replacement socket waits for the earlier
read and starts a fresh read from the confirmed cursor. Each transcript owns its
own work through its streaming state, which survives reconnect and changes on
clear or release. A late read cannot apply to a new transcript under the same key.

The ordering tests are in `session-state-cross-socket.test.ts` and
`ws-delta-coalescer.test.ts`. For retry and cursor invariants see
`ws-session-reconnect.test.ts`, `ws-session-resync.test.ts` and
`ws-persistence-resync.test.ts`.
