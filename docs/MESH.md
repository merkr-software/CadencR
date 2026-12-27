# Mesh between machines

Every CadencR install (desktop app or `cadencr serve`) is a machine with an id
(`<data>/node.json`) and a row in `mesh_nodes`. Machines pair with each other,
keep each other current, and let a device paired with one machine use every
other machine directly. There is no central machine. Code:
`packages/mesh/`, the crate `cadencr-mesh`, with the listener for remote
devices in its `remote` module. What it asks of the schedules and of the API
router goes through `MeshHost`. The routes a machine calls to hand over or read
a conversation are served by `packages/mcp/src/control/peer_routes.rs`.

User guide: `packages/landing/src/pages/docs/machines.mdx`.

## Flow at a glance

| Step            | What happens                                                                                                                                                             | Section                      |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------- |
| Pair            | A one-time code from one machine, pasted on the other, links both; sync then makes every machine known to all and gives devices a bundle to reach each one.              | Pairing, Sync, Devices       |
| Pick a machine  | The composer's launch picker (or a skill wizard's) lists this machine, Auto and the paired machines, with whether each has the project.                                  | Delegation, Placement        |
| Start there     | The desktop talks to that machine with its device token: find or clone the project by origin, create the conversation under a launch key, hand it the first prompt once. | Delegation                   |
| Machine offline | The launch waits in the queue of the machine the client talks to and is delivered once when the target is back.                                                          | Offline queue                |
| Pilot           | The remote conversation binds to that machine's socket: prompts, queue, settings, gates and notifications work as for a local one.                                       | Delegation                   |
| Hand off        | A skill with `--machine` pushes the branch and spawns the successor there through the project MCP; the caller follows its gates and final reply.                         | Sessions on another machine  |
| Schedule        | A schedule targets a machine or Auto; each run becomes a queued launch keyed by its occurrence.                                                                          | Schedules on another machine |
| Revoke          | Revoking a device or unpairing a machine is pushed to every machine and enforced again at startup.                                                                       | Revocation                   |

## Pairing

1. On machine B (remote access on): `POST /api/mesh/pairing-code` (loopback)
   or `cadencr pair --machine` returns a one-time code, valid 10 minutes:
   `cadencr-machine:` + base64url(JSON `{v: 1, node_id, name, urls,
   fingerprint, secret, key}`). Minting a new code invalidates the previous
   one. `key` is B's machine key (see "Machine keys"); a code from a CadencR
   that predates machine keys has none and still pairs.
2. On machine A (remote access may be off): `POST /api/mesh/pair {code}`
   (loopback) or `cadencr pair --join <CODE>`. A calls
   `POST <B>/api/mesh/pair/accept {secret, node, token}` (see "Peer calls"),
   giving B a node token to call A; B answers `{node, token}` with a token to
   call B. A refuses an answer whose `node.id`, or `node.key` when the code
   names one, is not the code's (`MESH_PAIR_IDENTITY_MISMATCH`). Both store
   the other, bind its machine key, and sync at once. Pairing again with an
   unpaired machine lifts the unpairing. `pair/accept` shares the phone
   pairing's rate limit. A refused attempt withdraws the token A minted; one
   with no answer keeps it (B may have linked A). The whole join, every
   address of the code included, has one 45 s deadline (`cadencr pair
   --join` waits 60 s for it). Every attempt is audited
   (`mesh_pair`, `mesh_pair_failed` on A; `mesh_pair`, `mesh_pair_rejected`
   on B).

Errors: `MESH_PAIRING_REMOTE_DISABLED` (409), `MESH_PAIRING_CODE_MALFORMED`,
`MESH_PAIRING_CODE_VERSION`, `MESH_PAIRING_CODE_INVALID` (used or expired),
`MESH_PAIR_SELF`, `MESH_PAIR_INVALID_MACHINE`, `MESH_IDENTITY_KEY_INVALID`
(400), `MESH_IDENTITY_KEY_CHANGED` (409), `MESH_PAIR_UNREACHABLE`,
`MESH_PAIR_IDENTITY_MISMATCH`, `MESH_PAIR_FAILED` (502).

Machine ids and device uuids are lowercase hyphenated UUIDs; another spelling
is refused, since ids compare as text.

### Machine keys

Each machine has a long-lived X25519 key pair in `<data>/node.key`, beside
`node.json` (`cadencr_mesh::machine_key`): created once (the first process
to write it wins), owner-only (`0600`) on macOS and Linux, never replaced.
Its public half (base64url) is `key` in the machine's pairing code and
adverts. Peers pin it to the machine id in `mesh_nodes.identity_key`
(`cadencr_mesh::identity_keys`):

- Learned from the first advert that names it: the pairing (code and
  answer) or the machine's own sync (authenticated by its node token, or by
  the pinned certificate of the machine called). A relay (an introduction,
  a peer list) may name it only for a machine this one knows through relays
  alone; once this machine has a link of its own with a machine (paired, a
  token to call it or minted for it, an endpoint it stated itself), only
  that machine pins its key.
- Never replaced while the machine stays paired. A machine that presents
  another key, in its own sync, in a pairing or through an introduction, is
  refused with `409 MESH_IDENTITY_KEY_CHANGED` before anything it sent is
  merged, and the attempt is logged at `WARN` and audited
  (`mesh_identity_key_refused`); a relay that names another key is ignored.
  A refusal that repeats every round is logged and audited once per
  process; the machine whose sync is refused logs that once per process
  and peer at `WARN` too ("the peer refuses this machine's key"), and keeps
  it in the peer's `last_error`. Such a peer holds no startup gate,
  neither the refusing machine's nor its own. A malformed key, or one
  nothing can be sealed to (a low-order point), is `400
  MESH_IDENTITY_KEY_INVALID`.
- Unpairing a machine forgets its key, so pairing it again binds the new
  one: a machine whose `node.key` was lost keeps its id but must be unpaired
  and paired again on every machine.
- Upgrade: a machine of the previous mesh build sends no key and is still
  synced with and paired; the first authenticated sync after its upgrade
  pins its key. Credentials introduced through a third machine need keys on
  both ends (see "Sync"). A machine downgraded to a build without machine
  keys reads no sealed introduction (its sync then fails to parse): unpair
  it and pair it again.

## Peer calls

Calls go to the peer's URLs in order (its last working URL first, while it
still advertises it) with a 4 s connect and 20 s request timeout, no proxy,
no redirect, HTTPS only, and answers read up to 4 MiB. The TLS certificate
must match the pinned fingerprint (from the code, then from the peer's
advert). A URL with a DNS name (a tunnel) that fails the pin is tried once
more with the system trust store, only when the machine stated that URL
itself (a pairing code, its own sync; not a relay): a tunnel terminates TLS
with its own certificate, so that call trusts the web PKI for the name the
peer advertised. IP URLs are pinned only.

Addresses (`cadencr_mesh::address`): a peer URL must be an `https://host[:port]`
origin (no credentials, path, query or fragment) and is stored in that form.
Loopback, unspecified, link-local (`169.254.0.0/16`, `fe80::/10`: cloud
metadata), multicast and broadcast addresses and `localhost` names are
refused: a machine leaves them out of its own advert and pairing code (a
Thunderbolt bridge or self-assigned interface has a link-local address),
adverts drop them before anything is stored, a pairing code is used over
the others (`MESH_PAIRING_CODE_MALFORMED` only when none is left), and calls
skip them, a DNS name being resolved through the same filter. Machines on one host reach each other over its LAN
addresses. Local policy: only a `MeshSelf` built with `allow_loopback_peers`
(several machines in one process: the integration tests) accepts loopback
peers; the service startup never sets it.

## Node tokens and scopes

A machine mints node tokens for each peer, stored hashed in
`mesh_node_tokens`. A peer keeps its two latest: a new one (re-pairing, an
introduction) replaces the oldest, so a pairing whose answer was lost, or two
introductions crossing, never cut a link that works. Unpairing revokes them
all, and a token of an unpaired machine is refused even before that. A token
minted through `POST /api/mesh/introduce` is sealed to the introduced
machine's key, so the machine that asked never sees it; it records that
machine (`introduced_by`), which vouched for the introduced one, so
unpairing it revokes them too. A peer sends it as
`X-Cadencr-Node-Token`, on the remote listener only. The token reaches only
the routes listed in `cadencr_mesh::scopes::NODE_ROUTES`, and only with the
route's scope; everything else answers `403 MESH_SCOPE_DENIED`, an unknown
token `401`. In a route, `{id}` matches digits only (a row id), so a literal
sibling such as `/api/features/active` stays out of reach; other `{name}`
placeholders match one segment. Machines grant each other every scope:

| Scope | Routes |
| --- | --- |
| `mesh.sync` | `POST /api/mesh/sync`, `POST /api/mesh/introduce` |
| `devices.provision` | `POST /api/mesh/devices/provision` |
| `sessions.read` | `GET /api/mesh/nodes`, `GET /api/mesh/self`, `GET /api/projects`, `GET /api/projects/{id}`, `GET /api/features`, `GET /api/features/{id}`, `…/status`, `…/sessions`, `…/agent-state`, `…/row-summary`, `GET /api/sessions/messages/{id}/full`, `POST /api/mesh/sessions/{session_uuid}/read`, `POST /api/mesh/sessions/{session_uuid}/follow` |
| `sessions.spawn` | `POST /api/mesh/sessions`, `POST /api/mesh/sessions/{session_uuid}/messages`, `POST /api/mesh/sessions/{session_uuid}/gates/respond`, `POST /api/features`, `POST /api/sessions/{id}/prompts`, `POST /api/sessions/{id}/interrupt` |
| `projects.clone` | `GET /api/projects/by-origin`, `POST /api/projects/clone`, `GET`/`DELETE /api/projects/clone-jobs/{job_id}`, `GET /api/projects/{id}/portable-settings` |

A paired machine is trusted with the whole mesh, as a paired device is:
scopes keep a node token off the rest of the API, not off some sessions, so
any paired machine may read, message or answer the gates of any session here,
whether or not one of its conversations follows it.

A slice that needs another route for a peer adds it to `NODE_ROUTES` under
the narrowest scope. WebSocket upgrades never accept a node token.

The token a machine holds to call a peer (`mesh_nodes.outbound_token`) and the
device tokens peers provisioned through it (`mesh_device_grants`) are sealed
with ChaCha20-Poly1305 under a key derived from the remote pepper
(`<remote data dir>/pepper`), the row as associated data.

## Sessions on another machine

`/cadencr:handoff`, `review`, `rescue` and `parallelize` take
`--machine=<node id>` (the skill wizard's machine picker writes it; an id no
machine of the mesh has fails the prompt with `MESH_UNKNOWN_MACHINE`, listing
the known ones). On another machine the expansion adds a "Cross-machine
session" section: commit, push, check `git ls-remote origin <branch>` equals
`HEAD` (or stop and say why), and write a brief that names this machine and
the predecessor's session uuid. Its placements are `pushed` (the default: the
pushed branch, fetched there), `new` and `project`; this worktree cannot
follow. `orchestrate` stays on this machine: Cadencr merges its workers.

The agent passes `node` to the project MCP tools:

- `project_spawn_session {node, ...}` finds the project there by origin
  identity (`GET /api/projects/by-origin`; a remote that is an SSH home path
  naming no account, `box:repo`, is each machine's own login's and is never
  sent: `409 PROJECT_ORIGIN_NO_ACCOUNT`, as for a queued or scheduled
  launch), clones it with this project's
  portable settings when missing (polling the clone job; a failure answers
  `502 MESH_PEER_CLONE_FAILED` with the peer's `clone_error`), then
  `POST /api/mesh/sessions` creates the conversation with the brief as its
  first prompt. `branch.mode: "pushed_branch"` (with `reuse_branch`) fetches
  the branch there (60 s at most) and fast-forwards it, refusing a branch that
  is not pushed (`MESH_BRANCH_NOT_FETCHED`), that diverged
  (`MESH_BRANCH_DIVERGED`) or that is checked out in the project's checkout or
  in a worktree with changes or with untracked or ignored files the push would
  replace (`MESH_BRANCH_CHECKED_OUT`); a clean worktree on it moves with it.
  Its worktree must be one it can get: a branch checked out in the project's
  folder itself, a worktree of it whose folder was deleted
  (`MESH_WORKTREE_MISSING`, until `git worktree prune`) and anything but an
  empty folder (or a symbolic link to one, which git follows), or a folder
  git still lists as another worktree, where its new worktree goes
  (`MESH_WORKTREE_PATH_TAKEN`) are refused.
  `branch.mode: "new_worktree"` (with `base`) fetches `base` the same way but
  moves no local branch: the new worktree gets a new branch (named from the
  project's branch prefix) forked from `origin/<base>`, which is also its
  compare and merge target, so a local `base` checked out there, behind or
  diverged, does not stop it. Any other ref git also reads `origin/<base>` as
  (a local branch or tag of that name, or `refs/origin/<base>`) is refused
  (`MESH_BRANCH_AMBIGUOUS`), even on the pushed commit: `git worktree add`
  refuses an ambiguous name. Each is looked up as git does, in its ref
  store (`git show-ref --verify`): a loose ref differing only in case counts
  where the file system ignores case (APFS by default), whatever
  `core.ignorecase` says, and a packed one never does. Without `base` the
  worktree forks from the project's `HEAD` there, and a project without any
  commit is refused (`MESH_PROJECT_NO_COMMIT`).
  The fetch runs SSH in batch mode: it fails rather than prompt. The peer runs its own checks (worktree, runtime, permissions)
  before fetching, and these checks refuse before the conversation exists
  there. They start with the project's folder: one the peer still lists but
  whose folder is gone (moved or deleted) refuses every launch, whatever its
  branch (`409 MESH_PROJECT_FOLDER_MISSING`). The worktree and branch checks
  are one function, `cadencr_projects::workflow::worktree::launch_preflight`, shared
  with a conversation another machine's composer starts (see "Starting
  elsewhere"). The answer carries the peer's `session_uuid`, `conversation_uuid` (the
  client opens `/machines/<node_id>/conversations/<conversation_uuid>`),
  `node_id` and `machine_name`. The session is followed as a local child is
  (`follow.gates`, `follow.completion`, `await_result`; see "Following a
  session on another machine"); `follow.merge`, `profile` and
  `permission_mode: "inherit"` are refused rather than dropped. The request
  goes under an `idempotency_key` kept here first (`mesh_handoff_keys`,
  deleted with the session): when it fails, a lookup of the key there finds
  a conversation made despite a lost answer, and its link and follow are
  made from it. When that cannot be told, the call answers `502
  MESH_HANDOFF_OUTCOME_UNKNOWN` and keeps the key: the same call repeated
  (same session, machine and request, within an hour) goes out under it
  again and gets what the first one made. The key goes once the link and
  the follow exist, or once the lookup tells nothing was made
  (`MESH_SPAWN_KEY_UNKNOWN`) or it failed there for good
  (`MESH_SPAWN_FAILED`).
- `project_read_session {node, session_uuid}` reads it through
  `POST /api/mesh/sessions/{session_uuid}/read`; the successor reads its
  predecessor back the same way. `node` must be another machine
  (`400 MESH_NODE_IS_SELF`): this machine's sessions are read by `session_id`,
  within the project's scope.
- `project_link_sessions {node, target_session_uuid}` records the link in
  `agent_session_remote_links` (a spawn records `spawned` by itself).
- `project_respond_gate {node, session_uuid, request_id, decision}` answers a
  gate there (`…/gates/respond`); only a conversation that follows the
  session or has a remote link to it may. `project_get_session_status` and
  `project_list_pending_gates {node, session_uuid}` read its state and pending
  gates (`…/follow` without waiting). `project_send_session_message {node,
  target_session_uuid, message}` delivers a message there (`…/messages`,
  steering the current turn: no other `delivery`). The conversation then
  follows that session's gates; `reply: "on_turn_end"` also follows the
  turn's end back.

### Following a session on another machine

A peer cannot open a WebSocket with a node token, and the machine running
the session (B) may be unable to call the one following it (A), so A always
calls. A conversation of A that follows one of B has a row in
`agent_session_remote_follows` (what it follows, the state it last saw, the
gates and turn ends it already delivered) and, while it is open, a loop that
long-polls `POST <B>/api/mesh/sessions/{session_uuid}/follow
{version, wait_ms, replies_after, source_session_uuid, waiting_replies}`
(`sessions.read`; `source_session_uuid`, the following conversation on A,
is required; `waiting_replies` says A understands partial updates). B
answers at once when the session differs from `version`, else when it
changes (a status event or a turn end) or after `wait_ms` (50 s at most,
under the usual 60 s idle timeout of proxies and NATs): an idle follow costs
about one request a minute.

```json
{ "session_uuid": "…", "conversation_uuid": "…", "title": "…",
  "state": "running | waiting | done | failed", "archived": false,
  "gates": [{ "request_id": "…", "kind": "permission", "payload": {} }],
  "replies": [{ "id": 7, "status": "completed", "body": "…" }],
  "version": "…" }
```

- Turn ends: B arms a wait in `mesh_peer_reply_waits`, per calling machine
  and following conversation (`node_id`, `source_session_uuid`), for every
  spawn and for every message with `await_reply` (A always asks one); the
  answer's `reply_wait_id` says the session can be followed (a machine that
  omits it runs an older CadencR). A machine waits at most once per message.
  The message's `deliver_reply` (false for `reply: none`; absent, true) is
  kept on its wait (`deliver_reply`): a wait without it keeps the turn
  followed but never comes back in `replies`, even when an earlier message
  of the same conversation asked for its reply.
  B records the message, its hand-over (`agent_message_dispatches`,
  `pending`) and the wait in one transaction, then claims the hand-over
  once: the same `message_uuid` sent again (a lost answer, or B stopped
  before handing it over) is handed over if it never was, and otherwise
  answers what became of the first (`dispatch_pending` while it runs, its
  `dispatch_error` if it failed), never delivering it twice. A handed-over
  conversation's brief is recorded with its caller's wait the same way. At
  startup B hands over a message recorded with its wait but never begun,
  and ends as failed the wait of a prompt whose hand-over failed, was cut
  by the stop, or was withdrawn by a Stop before the agent received it.
- A wait ends with the turn that answers it, as local reply waits do
  (`reply_wait::TurnReplies`): when a turn ends, the armed waits whose
  message the agent received (its receipt) are frozen with the local ones,
  with the transcript boundary; a turn that ends while the message is still
  on its way does not answer it, nor does a later prompt's wait. A turn that
  leaves background work running or a wake-up pending defers the answer
  (even when only another machine waits): each wake turn moves the
  boundary, and the last one ends the wait `completed`. Its body is every
  top-level text written up to the boundary after the request and after
  the point the agent took it in (`agent_messages.received_through`, kept
  on its live receipt, so a message queued behind a turn does not get that
  turn's texts), in order and separated by `---`. A body over 32 KiB
  keeps its end, after `… (N earlier characters omitted; read the session
  for the full text)`: only the newest texts are read, the older ones are
  only counted. A page that still overflows after JSON escapes keeps the
  end too, with the same marker. A new prompt first, the two-hour ceiling or a
  closed runtime end it `waiting`: the reason, then those texts (a partial
  update; no further reply comes for that request). A wake turn is owed
  only for settled tasks whose notice the running turn did not take in
  (one notice per ended task; a monitor's event lines do not count); one
  the provider has not opened within five minutes no longer defers the
  answer, which ends `completed`, while one a notice has opened is awaited
  however slow. A Stop leaves it armed
  for the next turn, and so does a restart of B. A failed turn ends it
  `failed` with the error, and also the waits whose message was handed over
  without a receipt; any turn end ends as failed the wait of a message a
  Stop withdrew before the agent took it in. Machines are told before the
  local requesters, so a local delivery that fails does not hold them back
  (a transcript that cannot be read leaves both armed).
- Replies are `completed`, `waiting` or `failed`. A follower that does not
  send `waiting_replies` (an older CadencR) gets a `waiting` end as
  `failed`, with the same body and a `failed` state, as it got before
  partial updates existed; A delivers a status it does not know as
  `failed`.
- `replies` lists that conversation's ended waits after `replies_after`, and
  only its armed waits keep `state` running: two conversations of A
  following the same session never see each other's replies. A reply's `id`
  is its place in the order turn ends were recorded on B (not the order they
  were armed), so a turn armed early and ended late is not skipped by A's
  cursor; turn ends recorded before this order existed keep their wait id,
  and later places come after every wait id B issued.
  One answer carries the replies that fit 1 MiB per page (one at least),
  each cut to 64 KiB per serialized reply with a note pointing to
  `project_read_session`; `more_replies` says more wait past them (A reads
  them all before it ends the follow of an archived conversation); its `version`
  names the last reply it carries, so A, past them, gets the next ones at
  once. A peer on the previous build reads these answers unchanged.
- A delivers each new gate as `<cadencr-gate from-node from-machine
  from-session-uuid from-conversation-uuid from-feature-title kind
  request-id>` and each turn end as `<cadencr-reply … status link="followed">`
  (the card marks a `waiting` one as a partial update, not as completed)
  (origin `system_generated`, notes `mesh_follow_gate` / `mesh_follow_reply`).
  Each delivery has a fixed message uuid (v5 of machine, session and gate or
  reply id), and the row records what was delivered: a restart of either
  machine never delivers twice. A delivery written but never handed to the
  agent (A stopped in between) is handed over when the follow sees it again.
  Nothing is delivered to a conversation archived on A: the follow checks
  again after each poll, and the archive is checked inside the transaction
  that writes a delivery and before its hand-over; the follow then ends.
- At startup A resumes every open follow; an unreachable or restarting B is
  retried (2 s doubling to 60 s) and the error recorded on the follow. A new
  message or spawn towards a follow waiting out its retry delay wakes it at
  once. Like a local child's link, a follow lasts until either side ends it:
  it ends when the session there is gone or archived (`state: gone`), when
  the machine is unknown, when the following conversation is archived or
  deleted, or when B runs a CadencR without the follow route
  (`MESH_FOLLOW_UNSUPPORTED`, reported in the conversation).
- Clients read `GET /api/features/{id}/remote-follows` (`RemoteFollow {node_id,
  session_uuid, state, title, pending_gates, follow_gates, follow_completion,
  last_error, updated_at}`) and refetch it on `app/mesh_follow_changed
  {feature_id}` (sent with `subscribe.mesh_events`; a bare event refetches
  every one shown). A gate answered on B, from A or there, leaves
  `pending_gates`.

Peer errors keep their code: `MESH_PEER_UNREACHABLE`, `MESH_PEER_REFUSED`
(with the peer's `status` and `code` in `details`), `MESH_PEER_NOT_LINKED`.
A read tries each of the peer's addresses in turn; a spawn is sent once and
moves to the next address only when the previous one could not be reached,
never after a timeout or a reset, so a slow peer never gets it twice. Such
a call that left without an answer fails with `504 MESH_PEER_OUTCOME_UNKNOWN`
rather than `MESH_PEER_UNREACHABLE`: it may have taken effect there.

## Sync

`POST /api/mesh/sync` (`mesh.sync`): both directions carry the same
`SyncPayload {node, peers, revocations, introductions, load?,
project_pins?}`:

- `node`: the sender's own `NodeAdvert {id, name, os, arch, cadencr_version,
  headless, capabilities, urls, fingerprint, version, key?}`; `version` is
  the sender's `updated_at` (bumped by a rename, a capability probe, or a
  change of its URLs or certificate); `key` is its machine key (absent from
  a CadencR that predates machine keys).
- `peers`: every machine the sender knows, receiver included, with
  `last_seen_at` and `linked` (the sender holds a token to call it).
- `revocations`: every `mesh_revocations` row.
- `introductions`: `{node, token?, sealed_token?}`: a token `node` minted
  for the receiver to call it. `token` (in clear) is taken only when the
  sender is `node` itself; a token the sender relays from another machine
  is `sealed_token`, sealed to the receiver's machine key for the context
  `introduction:<node id>:<receiver id>` (ephemeral X25519, HKDF-SHA256,
  ChaCha20-Poly1305). A relayed token in clear (an introducer that predates
  machine keys), or one that does not open, is refused and audited
  (`mesh_introduction_refused`, once per process for a refusal that
  repeats); the rest of the sync applies.
- `load` (optional): the sender's own `{running_agents, max_parallel,
  on_battery}`. `running_agents` counts conversations with a turn running;
  `max_parallel` is the cap advertised by `CADENCR_MAX_PARALLEL` when set,
  else `null` (no limit; placement excludes a machine at its cap, nothing
  else enforces it yet); `on_battery` comes from `pmset -g batt` (macOS) or
  `/sys/class/power_supply` (Linux: the `Mains` entries, else whether a
  battery discharges, for USB-C-only laptops), `null` when unknown. The receiver keeps
  it in memory, stamped on arrival, and reports it for 90 s; a CadencR that
  predates it sends none and its load reads `null`.
- `project_pins` (optional, omitted when empty): every record of
  `mesh_project_pins` the sender holds, `{origin, node_id, changed_at,
  changed_by}` (see [Placement](#placement), "One preferred machine per
  project"). A CadencR that predates it sends none and ignores the key (no
  `deny_unknown_fields`): it keeps its own per-machine value, and nothing
  fails on either side.

Merge order on receipt: an unpaired sender is refused first
(`403 MESH_NODE_REVOKED`), then a sender presenting another key than the
one pinned for it (`409 MESH_IDENTITY_KEY_CHANGED`); then revocations
(enforced at once), then the
sender's own advert (authoritative), then relayed adverts (applied only when
their `version` is newer; an unknown machine is added), then introductions,
then `project_pins` (after the revocation lock is released). A pin record
this build cannot read (an origin that is not a normalized identity, a
machine or author that is not a canonical node id, a timestamp that is not
RFC 3339, or stamped in year 9000 or later) is left out and logged; the
others and the rest of the sync apply.

The endpoint (`urls`, `fingerprint`) is what node tokens are sent to, so a
relay is held to more (`peers::merge`): it never replaces a fingerprint this
machine holds, and an advert naming another fingerprint leaves the URLs too
(a new certificate comes from the machine itself, or pairing again). A relay
may move the URLs of a known fingerprint (calls stay pinned to it, so a
machine whose address changed stays reachable), but the endpoint then counts
as relayed (`mesh_nodes.endpoint_from_self = 0`) until the machine states it
again: no browser origin, no system-trust fallback. A last working URL the
advert no longer lists is forgotten. So a machine reachable only through a
tunnel cannot be reached from a machine that only heard of it by relay (its
pinned call meets the tunnel's certificate): it links once one of the two
reaches the other directly, or by pairing them.

Each machine syncs with every peer it holds a token for and that has URLs,
every 30 s and at once after pairing, a revocation or `POST /api/mesh/sync-now`
(loopback). An unreachable peer backs off (30 s doubling to 5 min). A peer
that cannot be called (remote access off) stays current through its own calls.

Introductions: when a peer X reports it has no token for this machine, this
machine mints one for X and sends it. When X has no token for a peer Y this
machine can call, this machine asks Y (`POST /api/mesh/introduce {node: X}`,
X's advert with its key) to mint a token for X and relays it. Y answers
`{sealed_token}`, sealed to the key Y holds for X once the request is
merged (the request's key must match it), so the machine relaying it can
neither read nor use it; an answer in clear is not relayed. When Y has a
link of its own with X but no key for it yet (right after the upgrade, X
has not synced since), Y answers `409 MESH_INTRODUCTION_KEY_REQUIRED`
rather than take the introducer's word for it. So A paired with B, and B paired
with C, end up linked A↔C, including when only B accepts connections.
Introductions through a third machine need machine keys on the three
machines: Y refuses a request whose `node` has no key with `409
MESH_INTRODUCTION_KEY_REQUIRED` (an introducer of the previous build
records it as Y's `last_error`), and an introducer never asks for a target,
nor asks a peer, without a key. A machine of the previous build is linked
to others by pairing it directly, or once it is upgraded. Those asks
run in parallel, 5 s at most, and skip a peer whose last call failed; a
refused or late one is recorded as that peer's `last_error`. Y answers
`409 MESH_INTRODUCTION_NOT_NEEDED` (not an error) when it holds a working
token to call X: it hands X a token itself on its next sync, so no third
machine ever holds a token in the name of a machine Y reaches. An older
introducer records that answer as Y's `last_error` (`introduction refused`)
until X reports itself linked to Y, one sync later. No
introduction is issued, in either direction, while this machine's gate is
closed.

A peer is `online` when it was heard from (by this machine or, relayed, by a
machine this one syncs with) within 90 s, unless this machine's own last call
to it failed since.

## Revocation

`mesh_revocations(kind, subject, revoked_at, lifted_at, origin_node_id)`:
`device` names a `remote_devices.uuid` and is permanent; `node` names an
unpaired machine and is lifted only by pairing with it again. Merge: latest
`revoked_at`, latest `lifted_at`; revoked while never lifted or
`revoked_at >= lifted_at` (a tie is a revocation). Received records are
checked: timestamps must be RFC 3339 (else `400 MESH_REVOCATION_INVALID`), are
stored in one spelling and clamped to the time of receipt (a record cannot
outrank a later revocation by claiming the future); a machine cannot lift its
own unpairing. A lift or a revocation made here lands after the record it
answers even when that one was stamped ahead of this clock. Only records that
change something are written.

A revocation is enforced before it is stored, so a failure leaves it to be
merged and enforced again on the next sync or retry; at startup every stored
revocation is enforced again before the gate opens.

- `DELETE /api/remote/devices/{id}` revokes the device row (first, by the
  existing path), then its uuid on every machine: each revokes all its rows with that uuid (cache and sockets
  included) and forgets the grants for it.
- `DELETE /api/mesh/nodes/{id}` (loopback) unpairs a machine: every machine
  revokes its node tokens (and those it obtained by introducing others),
  drops its token to call it, its pinned machine key and its grants, and
  revokes the device rows it
  provisioned. Unpairing cuts the only route revocations take to it, so the
  revocations it has not received yet are pushed to it first with one sync,
  30 s at most: `mesh_revocations.changed_at` against
  `mesh_nodes.revocations_sent_at`, the start of the last sync this machine
  made with it that it acknowledged (stamped under `MeshNet::merges`, which
  every revocation write holds, before the payload is read). An answer to its
  own sync does not count: nothing says the answer reached it. Records from
  before this bookkeeping (`changed_at` NULL) are not counted. When it cannot
  be reached, or this machine holds no token or address to call it, the
  unpairing is refused with `409 MESH_UNPAIR_REVOCATIONS_PENDING` (`details:
  {pending, outcome, error}`); `?force=true` unpairs it anyway (it keeps
  accepting what those revocations revoke). The removal checks again under
  `merges`: a revocation made after the delivery refuses it the same way
  (`outcome` and `error` null), nothing removed.
- Every application writes a `remote_audit` row (`mesh_revocation`,
  `mesh_unpair`, `mesh_pair`, `mesh_pair_failed`, `mesh_pair_rejected`,
  `mesh_introduce`, `mesh_introduced`, `mesh_introduction_refused`,
  `mesh_identity_key_refused`, `mesh_device_provisioned`).

Gate: at service startup, before the remote listener is restored, the mesh
gate closes. Until every linked peer has synced or proved unreachable, the
remote listener answers device requests, device WebSockets and every node
call but the sync exchange itself (`POST /api/mesh/sync`; an introduction
issues a credential, so it waits) with `503 MESH_GATE_CLOSED`. A peer that answered but
whose state could not be applied keeps it closed until a later round
succeeds; a peer that can no longer be called (it refused this machine's
token, was unpaired, lost its URLs) stops holding it. Inbound syncs are
accepted while it is closed and count as heard. These refusals are expected:
the first of each closed period is logged as a warning, the rest not at all.

## Devices

`GET /api/mesh/device-bundle[?refresh=<node_id>]`, device token on the remote
listener or launch token on loopback:

```json
{ "device_uuid": "…", "machines": [
  { "node_id": "…", "name": "…", "is_self": true, "online": true,
    "urls": ["https://…"], "fingerprint": "AB:…", "device_token": null, "error": null },
  { "node_id": "…", "name": "…", "is_self": false, "online": true,
    "urls": ["https://…"], "fingerprint": "AB:…", "device_token": "…", "error": null }
] }
```

`device_token` is null for this machine (keep the credential used for the
call) and when provisioning failed (`error.code`: `MESH_PEER_UNREACHABLE`,
`MESH_PEER_NOT_LINKED`, `MESH_PROVISION_REFUSED`; a machine whose last sync
failed is reported unreachable without being called, unless `refresh` names
it). Tokens are provisioned on
demand (`POST /api/mesh/devices/provision {device_uuid, label}`,
`devices.provision`) and handed out again on later calls; `refresh` asks for a
new one when a machine refused the held token. Provisioning one device on one
machine runs one call at a time (a concurrent bundle waits and takes its
token), and the held grant is dropped before the call replaces it there. The
receiver checks, under the revocation merge lock, that neither the device nor
the machine asking was revoked (`403 MESH_NODE_REVOKED`). A provisioned device appears in
that machine's device list with `provisioned_by` set. The desktop app's
identity on peers is the `mesh_local_device_uuid` setting, replaced if revoked.
`403 MESH_DEVICE_REVOKED` for a revoked device.

## Clients

- `GET /api/mesh/nodes`: this machine, then every paired machine:
  `MeshNode {id, name, os, arch, cadencr_version, headless, is_self,
  capabilities, urls, fingerprint, online, last_seen_at, linked, last_error,
  load}`; `load` is `{running_agents, max_parallel, on_battery, reported_at}`
  (live for this machine) or `null`.
- WebSocket: `subscribe.mesh_events` on the `app` domain, then
  `app/mesh_nodes_changed {reason}`: refetch the list.
- The desktop shows them in Settings › Machines (`components/settings/machines/`):
  paired machines, the add flow (both directions; the join request waits up
  to 60 s, beyond pairing's 45 s deadline), unpairing (a `409
  MESH_UNPAIR_REVOCATIONS_PENDING` says how many revocations it missed and
  offers "Unpair anyway", `?force=true`, warning that devices revoked
  meanwhile may stay accepted there), devices with
  `provisioned_by` and `connected`, and reads `last_error` by its prefix
  (`unreachable:`, `refused (<status> [<CODE>]):`, `unreadable answer:`,
  `introduction …`, `key refused (MESH_IDENTITY_KEY_CHANGED):` for a peer
  presenting another key), so keep those prefixes when changing `PeerError`.
- Cross-origin: the remote listener admits, for CORS, WebSocket `Origin` and
  the SPA's CSP `connect-src`, exactly the `https://host[:port]` origins of
  paired machines' URLs that the machine stated itself (not ones a relay
  supplied).
- Desktop trust (Electron main, `electron/main/mesh-peer-*.ts`): main reads
  `GET /api/mesh/nodes` from the local service with the launch token and
  trusts exactly the paired machines' `https` origins with their
  fingerprints; the renderer only asks for a refresh
  (`mesh:refresh-peer-pins`) when its bundle changes. The app window opens no
  TLS connection itself (its CSP `connect-src` names the local service only,
  and main cancels any https/wss request from it): every call to another
  machine goes through main, HTTP over `mesh:peer-fetch` (aborted with
  `mesh:peer-fetch-abort`), WebSocket over a message port
  (`mesh:peer-socket`). Main refuses a URL that is not a pinned origin, opens
  the TLS connection to exactly that host and port, and writes nothing before
  the certificate's SHA-256 fingerprint matches one pinned for that very
  origin: two machines on one host (different ports) each pass only with
  their own certificate. A DNS name (a tunnel) whose certificate is not the
  pinned one passes when the web PKI vouches for that name (Node's bundled
  and the system's roots); an IP address never does. Main sends the
  renderer's device token to that origin only, never the launch credential
  (as a header or a socket subprotocol), the page's `Origin` or a custom
  tab's token, follows no redirect (the renderer gets the 3xx as is), asks
  for a compressed answer and decodes it (up to 128 MiB decoded). It keeps up
  to 6 connections per origin, idle ones for 30 s; an abort settles at once,
  even mid-handshake (10 s limit). When the pins narrow (a machine unpaired, its certificate or address changed), main
  closes that origin's pooled connections and open sockets, and only that
  origin's; the renderer reconnects to what is still pinned. A malformed
  fingerprint leaves that machine alone untrusted. A browser (phone, web
  client) calls the machines itself and trusts their certificates as the user
  accepted them.
- Addresses: a client calls a machine at one of its URLs and keeps it while
  advertised. When nothing answers there, it reads `GET /api/mesh/nodes` at
  the machine's other URLs (one search at a time, at most every 15 s, then
  less often up to every 5 min while none answers) and moves to the first
  whose `is_self` entry is that machine, if the bundle still lists it.
- Unpairing closes the machine's link and every open conversation socket of
  it here; a prompt or command still waiting for it fails with a message. A
  new address or device token reconnects them, and history that failed to
  load through the old address loads again.

## Delegation

A device pilots and starts conversations on another machine with its own
device token, straight to that machine (`requireMachineClient(nodeId)` in
`packages/desktop/src/lib/mesh/`).

- **Piloting.** A remote conversation (`/machines/{id}/conversations/{uuid}`)
  binds the session `ws-remote-<nodeId>-<featureId>` to that machine's socket
  and uses the regular composer: prompts with attachments (base64 in the
  prompt envelope, so every kind travels), `/clear`, Stop, slash commands from
  the remote machine, and the permission, question and plan gates. Gates on a
  sidebar row go to `GET /api/features/{id}/pending-gate` and
  `POST /api/features/{id}/respond-gate` on the owning machine. Everything the
  view reads is wrapped in `MachineScope` (`lib/mesh/machine-scope.tsx`): a
  transcript block that names a conversation or message by id reads it from
  that machine (sender, spawned card, child gate, reply, `@@` link, full
  message content via `/api/sessions/messages/{id}/full`) and opens it there;
  a card or gate reads its follow from the parent's machine
  (`["mesh", nodeId, "remote-follows", featureId]`, refetched on that
  machine's `app/mesh_follow_changed`). A link to a conversation that runs on
  this machine (`/machines/<selfId>/…`) opens its local route, found with
  `GET /api/features/by-uuid/{uuid}` (`404 FEATURE_UUID_UNKNOWN` when it is
  not here).
- **Same controls as here.** Model, thinking effort, Fast mode, permission and
  access mode, ACP session options and the Claude profile change over the
  session's socket like a local session's. The catalog, profiles and bypass
  setting are that machine's (`GET /api/agent-catalog`,
  `GET /api/agent-profiles`,
  `GET /api/workspace/settings/claude_bypass_permissions_enabled`), cached
  under `["mesh", nodeId, …]`. Each prompt carries the profile picked there.
- **Prompt queue.** A follow-up sent while the agent works is queued on that
  machine (`GET|POST /api/sessions/{id}/prompt-queue`,
  `PATCH|DELETE …/prompt-queue/{item}`, `POST …/prompt-queue/{item}/send`,
  `lib/mesh/machine-prompt-queue.ts`); the machine link subscribes to
  `prompt_queue_events` and refetches on `app/prompt_queue_changed`.
- **Drafts.** A remote conversation's draft is kept on this device under
  `cadencr:remote-draft:<nodeId>:<uuid>` (localStorage), one per machine and
  conversation. Drafts written before that key existed are not migrated.
- **Notifications.** Gates and finished turns of other machines' sessions,
  read from the status sockets the client already holds, notify this device
  like its own (`lib/mesh/remote-notify.ts`): the same setting, nothing while
  the conversation is focused on screen, the notch mode falls back to the
  system banner. A click opens the remote route (`routeType: "machine"`,
  `machineId`, `conversationUuid` in `notify:send`). The title names the
  conversation as `GET /api/features/{id}` on that machine has it then (the
  machine's list read earlier can predate a rename), the listed title when
  that read fails (logged). The body is read on that
  machine with its client, as for a local session (`lib/notification-body.ts`):
  a gate says what it asks from `GET /api/features/{id}/pending-gate` (tool
  and target, first question, or the plan's title), when the open gate is the
  one notified (same request id); a finished turn, a gate no longer open
  (`404`) or one that cannot be read (logged) shows the start of the latest
  reply from `GET /api/features/{id}/message-preview`, and a machine that does
  not answer at all leaves the conversation's title. Both endpoints predate
  the mesh, so a peer on an older build answers them unchanged. The same gate (request id)
  or turn end (turn start) notifies once across reconnects and snapshots. A
  browser (phone) gets Web Push only from the machines it subscribed to:
  machines relay no notification to each other (see Known limits).
- **Gates in the sidebar.** "Answer newest request" and the quick reply's
  auto-open consider other machines' rows (`stores/remote-pending-gates.ts`):
  the newest gate wins by its opening time; another machine's row opens in
  the tree, as "For me" lists only this machine's.
- **This machine's actions.** The remote route mounts no pane or control
  that acts on this machine: no editor, terminal, Git or browser pane, no Git
  or custom action, no Finder reveal. They stay visible, greyed, so a remote
  conversation keeps a local one's layout. One source says which machine runs
  the conversation on screen: `useRemoteWorkspace()`
  (`lib/mesh/remote-workspace.ts`, from the route and the machine registry);
  every entry point reads it and words the reason the same way, "Available on
  <machine>, where this conversation runs".
  - The pane strip (`RemoteWorkspaceTabs.tsx`) shows Agent on screen and
    Terminal, Git, Editor, Browser and Preview greyed (`aria-disabled`, so
    they keep a tooltip), then Auto layout and Layouts greyed; the phone's
    tab bar (or rail) does the same for Terminal, Git and Files. The header
    holds Custom actions and Git actions greyed. Their tooltips give the
    name, the reason and the live binding; a click or tap shows the reason in
    an info toast.
  - The shortcuts of these actions (`REMOTE_UNAVAILABLE_SHORTCUTS` in
    `lib/mesh/remote-unavailable-actions.ts`: the four panes, auto layout, the
    Git picker, commit, push, pull request, custom actions, search in files,
    set label, archive) open nothing: each press shows the reason once, in
    one info toast (`mesh-remote-only`) that a second press replaces.
  - The palette lists the same commands greyed with the reason in the row
    and its preview (`remoteOnlyCommands`); picking one shows the toast.
  - A remote row's context menu (`RemoteConversationRowMenu.tsx`) holds the
    local row's entries: Open and Copy feature title work; Pin, Rename, Mark
    as unread, Set label, Copy branch, Copy worktree path and Archive are
    greyed, and its last line gives the reason. The hover and keyboard row
    actions stay left out.
  - What works on a remote conversation stays active: the composer, queue,
    gates, model and mode controls, the transcript and its search, Stop.
    Archiving goes through this machine's API only, so it is greyed there.
  The sidebar selection is cleared on the remote route, and a file link says
  which machine holds the file.
- **Starting elsewhere.** Before the first prompt, the launch manifest picks
  the machine (`stores/launch-machine-store.ts`). A pick, or a project's
  preferred machine, waits for the device bundle; a picked machine unpaired
  since, or a bundle that failed to load, refuses the send (the draft stays)
  instead of running it here. The destination is resolved once per send
  (`lib/mesh/launch-plan.ts`) and shared with the skill wizard, which writes
  `--machine` relative to the machine that runs the prompt (no flag: that
  machine). The branch the composer shows travels as the checkout or fork
  base, picked or this checkout's current branch, even when the destination
  sits on another one; only an unknown current branch leaves the destination's
  HEAD. A base the destination has only as a remote-tracking branch forks
  from that `<remote>/<base>` (the new branch, not the base, is checked out).
  Checking a branch out there never disturbs work in progress: the launch
  sends `refuse_work_in_progress` with `POST /api/git/checkout`, and the
  destination answers 409 `CHECKOUT_UNCOMMITTED_CHANGES` (its project folder
  has uncommitted or untracked changes) or `CHECKOUT_AGENT_WORKING` (a
  conversation of any project in that checkout has an agent working or
  waiting at a gate, or a launch "on branch" switched it for a conversation
  whose first prompt is not taken yet) instead of switching; already on that
  branch, nothing is refused. Such a checkout, and a launch's "From branch"
  fork in the project folder, never overwrite an ignored file the branch
  tracks (`git checkout --no-overwrite-ignore`; Git refuses as for an
  untracked file); the user's own branch picker keeps Git's default. A
  launch "on branch" through `POST /api/mesh/sessions` (queued or handed
  over) holds the folder on its branch until its first prompt is taken, and
  checks just before that prompt that the folder is still on it: the user's
  own picker is not held back, and a folder switched meanwhile leaves the
  conversation started without its prompt (`dispatch_error`
  `CHECKOUT_BRANCH_SWITCHED`). A composer's direct start (checkout, then the
  conversation, then its prompt, each its own request) holds nothing between
  them. The start fails with the checkout's reason and the draft stays. A
  destination older than the flag ignores it and lets Git decide, as the
  branch picker does. Sending on another machine
  runs `startOnMachine`: `GET /api/mesh/projects/{id}/origin` here (the
  origin read from the project's folder now, and stored when it changed:
  the project list caches it and misses a remote changed since; a folder
  moved or deleted outside Cadencr names its last stored origin), then
  `GET /api/projects/by-origin?identity=` there; when the
  project is missing, `GET /api/projects/{id}/portable-settings` here, then
  `POST /api/projects/clone` there and poll `GET /api/projects/clone-jobs/{id}`
  (Cancel: `DELETE`); then `POST /api/features` with the same worktree choice,
  `launch_branch` and a `launch_key` (a UUID kept per composer and destination in
  localStorage, `cadencr:launch-key:<featureId>:<machine|queue>:<nodeId>`,
  with what a direct launch makes there (its worktree choice: once it
  changes, sending again is another launch under a new key), until a launch
  from it succeeds or is cancelled; lowercased by the machine), an
  optional `POST /api/git/checkout`, and `GET /api/features/{id}`. The machine
  records the key with the conversation (`feature_launch_keys`, deleted with
  it): the same key answers the conversation it already made (`409
  FEATURE_LAUNCH_KEY_TAKEN` from another project). When the create's answer is
  lost (no response, or a 5xx), the desktop asks `GET
  /api/features/by-launch-key/{key}`: that conversation is the one; `404
  FEATURE_LAUNCH_KEY_UNKNOWN` means none was made and the create is sent again
  under the same key; any other answer (an older build without the route)
  stops the start with "did not say whether it created the conversation".
  `launch_branch` (`project_folder`, `project_branch {base?}`,
  `new_worktree {base?}`, `branch_worktree` with `reuse_branch`) says what
  the first prompt will make there; the machine runs the launch checks of
  `POST /api/mesh/sessions` on it before creating anything (nothing is
  fetched: a base must be a commit there or a branch of exactly one of its
  remotes) and answers `409` `MESH_PROJECT_FOLDER_MISSING`,
  `MESH_BASE_UNRESOLVED`, `MESH_PROJECT_NO_COMMIT`,
  `MESH_BRANCH_CHECKED_OUT`, `MESH_WORKTREE_PATH_TAKEN` or
  `MESH_WORKTREE_MISSING`: no conversation, launch key or worktree is left
  there, and the composer shows the reason in the user's language, with the
  machine's message in the details. A repeat whose key already made the
  conversation gets it back before these checks, even if what it made
  changed what they would answer. A machine older than the field ignores
  it, and its first prompt fails there as before. A
  Cancel during the create or while the conversation opens, and a later step
  that fails (the checkout), discard it with `DELETE
  /api/features/by-launch-key/{key}`: the machine checks that no message was
  ever saved in it and deletes it in one write transaction (a prompt is saved
  before its turn starts, so another client that opened it meanwhile either
  sent first or finds it gone); `409 FEATURE_LAUNCH_IN_USE` keeps one another
  client already sent a prompt in (a toast says so), `404
  FEATURE_LAUNCH_KEY_UNKNOWN` means none was made. The first
  prompt is handed to the remote session, the app opens the remote route and
  removes the empty local conversation (nothing writes to it afterwards, its
  draft included: `lib/saved-feature.ts`). Before that prompt, the session
  there takes the composer's provider, model, permission mode, access mode,
  thinking effort and Fast mode (when that machine's model offers it), and the
  prompt carries a Claude profile picked here (not merely this machine's
  active one) when that machine has one by that name; a toast says what was
  left out. Each setting is a tracked session command: the prompt waits for
  the machine's answer to every one (every setting answers its `ref`, so
  silence after 10 s is not a confirmation), and a refused or unanswered one
  holds it (back in the composer, with its attachments, before what was typed
  since; its uuid and branch setup stay stored, marked `returned`, and go with
  the composer's next send, which claims them so a send typed meanwhile is a
  new prompt, until that machine's history shows it). A setting that cannot even leave (the socket is down) keeps the
  prompt for the next connection.
  The composer takes no other prompt meanwhile. The pending first prompt
  carries a `messageUuid` chosen when it is kept, sent with every attempt (the
  machine stores a user message once per uuid), and stays in localStorage
  (`cadencr:remote-first-prompt:<sessionId>`) until that machine's history
  shows the message under that uuid; a reload or a reconnect first loads and
  checks the history, then sends it again under the same uuid. One window of the device
  sends it at a time (Web Lock named after the storage key). Everything is
  bound to the session it was started for, whatever the view shows meanwhile.
  One not sent within a day is dropped (not one given back to its composer).
  A conversation created there that is not listed within 10 s stays there
  (every client of that machine was told about it; one may use it already):
  sending again under the same key opens it. A project without a git remote
  cannot be started elsewhere.
- Stop all agents, OS suspend and the local status book ignore remote
  sessions.

## Placement

`POST /api/mesh/placement` (loopback and device listeners; no node scope)
says where a new task should run:

- Body: `{project_id | origin_identity, provider_id, model_id?,
  exclude_unreachable?: [node_id]}`. A client lists in `exclude_unreachable`
  the machines it cannot reach itself; they are excluded with
  `unreachable_from_device`.
- The answering machine builds one candidate per machine of `GET
  /api/mesh/nodes` (online state, capabilities, `load`), asks every online
  peer `GET /api/projects/by-origin?identity=` with its node token (in
  parallel, 4 s each), reads the project's `preferred_machine` pin (for a
  project this machine lacks, the pin the mesh holds for its repository: see
  below) and runs
  `cadencr_mesh::placement::place`. A peer that cannot answer is excluded with
  `project_unavailable` and the error in `detail`; a project without a git
  remote only runs where it is.
- Answer: `{chosen: {node_id, name} | null, ranked: [{node_id, name, is_self,
  eligible, reasons, exclusions, detail}], pinned_node_id}`. Ranking rules and
  codes: `packages/mesh/src/placement/ranking.rs` (pin, project present then cloneable,
  requesting machine, load, AC power over battery, name). A request from a
  device, or from a schedule, has no requesting machine. A machine whose load
  is unknown (an older peer) never ranks as less busy: the load rule ties for
  every machine the earlier rules tie with it, so the order stays total; an
  offline peer is not asked about the project, so its entry carries no
  project fact.
- The desktop's "Auto" (composer launch picker and skill wizard) resolves it
  when the picker opens and again right before sending, then starts the task
  through the regular path (here, or `startOnMachine`). The chosen machine
  and its reasons are kept on the conversation as the feature setting
  `placement` (`PlacementSummary {node_id, name, reasons, decided_at}`, JSON,
  validated on write) on the machine that runs it.

### One preferred machine per project

The pin (`preferred_machine`, Project Settings › General) is one value per
repository across the mesh: projects are matched by origin identity (as `GET
/api/projects/by-origin` does), and the latest change wins, "No preference"
included. A project without a git remote keeps a setting of its own machine.
`packages/mesh/src/project_pins.rs` owns it:

- The settings file stays what Project Settings and Auto read. Each machine
  also keeps the latest change per repository in `mesh_project_pins
  (origin_key, node_id, changed_at, changed_by)`, `origin_key` being the
  identity's lookup key (lowercased on a case-insensitive forge), including
  for repositories it does not hold; and, per local project,
  `mesh_project_pin_baselines (project_id, origin_key, node_id)`: the value
  last brought in line.
- Order: `(changed_at, changed_by, node_id)` compared as text (RFC 3339 UTC
  with milliseconds), so a tie is broken the same way everywhere. A change
  made here is stamped now, or 1 ms after the record it replaces when this
  clock runs behind; a received record stamped ahead of this clock is kept
  as sent, so the change made last still wins.
- The unit is a settings file as the disk sees it (names that differ only by
  case are one file on a disk that ignores case): projects of one name share
  one file, one value and one baseline. A file shared by projects of different
  repositories is left out of the sync; changing its pin here answers
  `409 PROJECT_PIN_SHARED_SETTINGS_FILE` (the value is saved locally).
- Reconciling a file compares its value, its baseline and the record: a
  value that moved from its baseline was changed here and is published; a
  record that differs was changed elsewhere and is written to the file, only
  over the value read (a write made meanwhile is kept and published next);
  the settings watcher then tells clients to refetch. A project seen for the
  first time (added, cloned, or pinned before pins were shared) takes any
  existing record over the value it brought, so a clone's portable settings
  never override it; with no record, its value is published stamped
  `1970-01-01T00:00:00.000Z`, which any later change outranks (two machines
  that each held a pin before the upgrade converge on the tie-break).
- When: on a write here (`PUT /api/projects/{id}/settings` with that key,
  the settings file editor when the value changed and is valid, MCP
  `update-settings`; then a sync round is woken), when a sync brings a newer
  record (for that repository's projects), and at the start of every sync
  round while the machine has peers (a hand edit, a clone, an origin found
  later: a project cloned or added picks the record up within one round). A
  file that cannot be read or written is skipped and retried each round; the
  error is the one Project Settings and Auto meet on the same file.
- Placement asked about a repository this machine lacks (`origin_identity`
  without a local project) uses the record's machine as the pin.
- A pin naming a machine that is later unpaired stays as is: Project
  Settings shows it as a machine no longer paired, and Auto ranks it
  `pin_unavailable`.

## Offline queue

A task started for a machine that is offline waits in the launch queue of
the machine the client talks to, and is delivered when that machine comes
back. The queue lives there and nowhere else: if that machine goes offline
too, the queue waits with it.

- Table `mesh_launch_queue`: `uuid`, `target_node_id`, `project_id`,
  `origin_identity`, `remote_url` (read from the project's folder when the
  launch is queued or its schedule fires, then kept), `title`, `prompt`,
  `attachments` (JSON
  `{blob, mimeType, fileName, kind}`: the bytes go to the blob store),
  `branch` (JSON `PeerBranch`), `provider`, `model`, `thinking_level`,
  `permission_mode`, `access_mode`, `placement`, `requested_by_kind`
  (`device` with the device uuid, or `node`), `schedule_id`, `state`,
  `attempts`, `next_attempt_at`, `sent_at`, `last_error_code`, `last_error`,
  `last_error_details`, `delivered_session_uuid`,
  `delivered_conversation_uuid`, `lease_token`, `lease_until`,
  `outcome_pending_since`.
- States: `waiting` → `delivering` → `delivered`; `failed` (a typed refusal,
  retried only on request), `cancelled`, `skipped` (replaced by a newer run of
  the same schedule before it was sent, code `MESH_QUEUE_REPLACED`).
- Delivery runs when a machine becomes reachable or syncs
  (`app/mesh_nodes_changed`), when a launch is queued or a delivery ends, at
  the next retry time of a waiting launch, and every 30 s, three launches at
  a time; a schedule's run takes the same path.
  A delivery holds the row under a lease (`lease_token`, 20 min): every write
  of that delivery names its token, so one that outlived its lease writes
  nothing, and each pass returns expired leases to `waiting`. It first asks
  the machine whether the launch's key already made a conversation there
  (`POST /api/mesh/sessions {lookup: true, idempotency_key}`): if so it is
  delivered without sending anything again. A machine that refuses the
  lookup itself predates queued launches: the launch fails with `409
  MESH_PEER_UPGRADE_REQUIRED` before any clone there. Otherwise it
  finds or clones the project there (as `project_spawn_session` does), then
  `POST /api/mesh/sessions` with `idempotency_key` = the launch uuid. A
  transient failure (`MESH_PEER_UNREACHABLE`, `MESH_PEER_OUTCOME_UNKNOWN`,
  `MESH_PEER_CLONE_TIMEOUT`, `MESH_PEER_CLONE_INTERRUPTED`,
  `MESH_PEER_NOT_LINKED`, or a refusal with status
  429 or ≥ 500, `MESH_GATE_CLOSED`, `MESH_SPAWN_IN_PROGRESS`) waits 30 s,
  doubled up to 5 min; a machine that comes back lifts its launches' wait.
  `attempts` counts the deliveries tried and sets that backoff, except a
  `MESH_GATE_CLOSED` refusal (the machine is still syncing after its
  restart): it is retried 5 s later and does not count, for 2 min from the
  first such refusal in a row (`gate_closed_since` in the error's details),
  then counts like any other.
  Any other error fails the launch with its code, message and details: a
  machine refuses for good with a 4xx, never a 5xx, what a retry cannot
  change (a project folder gone there is `409 MESH_PROJECT_FOLDER_MISSING`,
  not a git error). A
  launch interrupted by a restart goes back to `waiting` (retried at each
  pass until that succeeds). A launch whose machine was unpaired never goes
  back to `waiting` (a transient failure, a lost lease, a restart): it fails
  with `MESH_NODE_UNPAIRED`, or `MESH_NODE_UNPAIRED_SENT` when it was sent
  (its conversation may exist there), and cannot be retried (`409
  MESH_NODE_UNPAIRED`) until that machine is paired again. A clone job the
  machine lost (it restarted, so
  its job poll answers `404 NOT_FOUND`) is looked up by origin again and
  started again, twice at most and within one 15 min clone budget, then `503
  MESH_PEER_CLONE_INTERRUPTED`. A conversation
  created there whose first prompt did not start is still `delivered`, with
  `MESH_LAUNCH_PROMPT_NOT_STARTED` as its error. One answered while its
  first prompt was still starting (`dispatch_pending`) keeps
  `outcome_pending_since`: the key's outcome is looked up again (every
  minute or so while the machine is online) until the prompt's end is known,
  then a failure becomes that warning, on the schedule's last run too; after
  an hour without an answer the warning is `MESH_LAUNCH_PROMPT_UNCONFIRMED`.
  Launches delivered, cancelled or skipped are forgotten after 7 days;
  failed ones stay until retried or dismissed. A forgotten launch's
  attachment blobs are deleted unless another launch or a transcript still
  refers to them and none was stored again within the last minute. Every
  writer of a blob reference (a launch, the image backfill that moves
  transcript images out of their rows) holds `blobs::references::writing`
  from storing the blob to committing its row, and the check before a
  delete and the delete hold
  `reclaiming`: a blob stored again for a new reference is never deleted
  under it.
- The receiver keeps `mesh_spawn_requests(idempotency_key, from_node_id,
  claim_token, feature_id, response, failure)`: the same key answers the
  conversation it already created, a key still being handled answers `409
  MESH_SPAWN_IN_PROGRESS`, a key used by another machine `409
  MESH_SPAWN_KEY_TAKEN`. The service handling a key holds it in memory and
  writes it only under its `claim_token`; a key no running work holds (its
  service stopped) is taken over at once with a new token, and the old
  work's writes then change nothing. The conversation's row and the key's
  `feature_id` commit together, so a key that has one never creates another:
  taken over, it turns into `409 MESH_SPAWN_FAILED`, which fails the launch.
  A refusal before that commit frees the key; a failure after it is kept as
  the key's outcome. The work runs to its end even if the request is
  dropped. An answer given while the first prompt was still starting is
  rewritten with how that prompt ended; one whose work stopped first reads
  as `dispatch_error` "interrupted". `lookup: true` (with `project_id` 0 and
  an empty message) only reads a key: its answer, `409
  MESH_SPAWN_IN_PROGRESS`, `409 MESH_SPAWN_FAILED`, or `404
  MESH_SPAWN_KEY_UNKNOWN`; a lookup without a key is `400`. Keys are never
  forgotten, so a retried delivery
  never creates a second conversation, however late.
- `GET /api/mesh/queue` lists open launches and those settled within a day
  (`QueuedLaunch`, with `target_name` and `sent`). `POST /api/mesh/queue`
  queues one (`EnqueueLaunchRequest {uuid?, target_node_id, project_id, title?,
  prompt, attachments, branch, provider?, model?, thinking_level?,
  permission_mode?, access_mode?, placement?}`; `400
  MESH_QUEUE_TARGET_IS_SELF`, `409 PROJECT_NO_ORIGIN`, `409
  PROJECT_ORIGIN_NO_ACCOUNT`). `uuid` is the
  client's launch key: a repeat from the same requester for the same machine
  and project answers the launch already queued (`409 MESH_QUEUE_UUID_TAKEN`
  otherwise).
  The desktop sends its composer's launch key and repeats a request whose
  answer was lost once. `DELETE
  /api/mesh/queue/{uuid}` cancels a launch not yet sent, or dismisses a
  failed one (`409 MESH_QUEUE_ALREADY_SENT`); `POST /api/mesh/queue/{uuid}/retry` sends
  a failed one again (`409 MESH_QUEUE_NOT_FAILED`): the machine's refusal
  settled the earlier request, so it is not sent until delivered again and
  can be cancelled meanwhile. Loopback and device
  listeners only.
- Every change broadcasts `app/mesh_queue_changed {uuid, state}` on the
  `mesh_events` subscription.
- Unpairing a machine fails its open launches (`MESH_NODE_UNPAIRED`, or
  `MESH_NODE_UNPAIRED_SENT` for one already sent), again once the revocation
  is stored for one a delivery put back meanwhile; those
  already delivered to it leave the list (their conversation is out of
  reach): once the revocation is stored, as the list reads it, one
  `app/mesh_queue_changed` tells clients to read it again.
- Desktop: an offline machine stays selectable in the composer's launch
  picker (not without a git remote); Send then reads "Queue for <machine>"
  and posts the first prompt to the queue (`lib/mesh/queue-launch.ts`), the
  empty local conversation goes and the project's home opens. The queue
  carries neither a Claude profile nor Fast mode: a launch with either is
  refused before it is queued, its draft kept, and the toast says to pick the
  default profile and turn Fast mode off, or to send it once the machine is
  back. Under the
  project the sidebar shows each open launch (`QueuedLaunchRows`): "Waiting
  for <machine>" with Cancel, the typed error with Retry and Cancel once
  failed (Cancel only for a machine no longer paired; a `MESH_PEER_REFUSED`
  whose `details.code` is `CHECKOUT_UNCOMMITTED_CHANGES`,
  `CHECKOUT_AGENT_WORKING` or one of the launch checks' codes
  (`placementRefusalText`, `lib/mesh/launch-branch.ts`) reads in the user's
  language), until that machine
  lists the delivered conversation. A delivered launch carrying
  `MESH_LAUNCH_PROMPT_NOT_STARTED` or `MESH_LAUNCH_PROMPT_UNCONFIRMED` stays
  with that warning: "Open" puts its prompt in that conversation's draft on
  this device (once: a draft already holding it is left as it is) and opens
  it, "Dismiss" hides it on this device
  (`cadencr:dismissed-launches`). The queue is read whatever the machines
  paired (a launch the last unpair failed still shows), again on every app
  socket reconnect, and a failed read shows with Retry under the projects
  with launches (once, under the first project shown, before any read).
  Auto never queues: it only picks machines online now.

A queued launch carries its first prompt in `PeerSpawnRequest`: without
`source_session_uuid`, the receiver sends `initial_message` and
`attachments` as the user's first message (message uuid derived from the
key) instead of a brief, and keeps `placement` as the conversation's
`placement` setting. `PeerBranch` also takes `project_branch {base?}` (a new
branch in the project's checkout, forked from `base` or its `HEAD`; nothing
is fetched, so `base` must be a commit there or a branch of exactly one of
its remotes, else the launch is refused before the conversation exists,
`409 MESH_BASE_UNRESOLVED`) and `on_branch {branch}` (check out that
branch there, refused over work in progress as an "On branch" start is: the
launch fails with `MESH_PEER_REFUSED` carrying the `CHECKOUT_*` code, and
can be retried); `new_worktree` takes an optional `base`.

## Schedules on another machine

`schedules.target_node_id` (`ScheduleTarget.node`) runs a schedule's
conversations elsewhere: `null` is this machine, a paired machine's id, or
`auto`. Only a `new_conversation` schedule without a condition or profile can
target another machine (`SCHEDULE_NODE_NEEDS_NEW_CONVERSATION`,
`SCHEDULE_NODE_CONDITION`, `SCHEDULE_NODE_PROFILE`); naming this machine
stores `null`.

- At fire time the run becomes a queued launch, delivered by the queue
  (at once when the machine is online). Its uuid derives from this machine,
  the schedule and the occurrence
  (`cadencr:schedule-launch:{node}:{schedule}:{occurrence}`), so a run fired
  twice is one launch and two machines' schedules never share a key; a run
  queued under the earlier key (without the machine) is still found. A
  newer run marks the previous one `skipped` while it is not yet sent; one
  already sent keeps waiting for its answer. Editing, pausing or deleting
  the schedule bumps `schedules.revision` and, in the same commit, cancels
  its run not yet sent and dismisses a failed one, whose error the run
  keeps. A run queues only while the revision it started from (and, for a
  timer run, the scheduler's claim) still holds, checked in the queueing
  commit; otherwise it is dropped. The schedule's next run is then left as
  the edit set it, also when the run had queued before the edit. The run is
  recorded `sent` with `last_node_id` and `last_queue_uuid`; delivery fills
  `last_conversation_uuid`, a failure turns it `failed` with the error, a
  cancel `skipped`.
- `auto` asks placement at each run (no requesting machine) and writes the
  placement summary on the conversation. The machine chosen for an
  occurrence is kept (`run_occurrence`, `run_revision`, `run_node_id`)
  before anything is sent, this machine included: a run retried after a
  restart goes where it first went, to its queued launch if there is one. When no machine is eligible the run
  fails with "No eligible machine for this run" and the exclusions; it never
  falls back to this machine. A prompt that asks `/cadencr:* --machine=auto`
  is resolved the same way at fire time.
- A target that is unpaired, or unknown at fire time, pauses the schedule
  with `paused_reason` (Run now answers it as its error); resuming clears it.
  The reason names the machine as this machine knew it (its record outlives
  the pairing), by id only when it never had a name.
  The schedule never runs here instead.
- The schedule editor's Machine select (this machine, Auto, the paired
  machines, offline ones marked) shows for a new-conversation schedule; the
  list names the machine, the pause reason and where the last run went. A
  `/cadencr:*` prompt scheduled with the skill wizard on Auto keeps
  `--machine=auto`.
- `project_create_schedule {node}` makes a schedule that starts a new
  conversation of the caller's project on that machine; the caller owns it
  through `schedules.created_by_feature_id`, so `project_update_schedule`
  (which also takes `node`), `project_delete_schedule` and
  `project_list_schedules` reach it.

## Known limits

- A paired machine is trusted by the whole mesh: it can introduce others and
  call every machine with the scopes of its node tokens. A machine this one
  knows only through relays is known by the key the first relay reports
  (that relay vouches for it); once pinned, no other machine can replace
  that key. A sealed introduction proves who can open it, not who minted
  it: a paired machine can relay a token that does not work, which the
  receiver drops on its first refused call. Pair only machines you control.
- The launch queue lives on the machine the client talks to: while that
  machine is off, its queued launches wait with it.
- A remote conversation mounts no editor, terminal, Git or browser pane:
  those act on the machine that runs it. Their entries show greyed with that
  machine's name (see Delegation, "This machine's actions").
- Web Push is not relayed between machines, by choice: each machine pushes
  only its own conversations' gates and finished turns to the browsers
  subscribed to it. A phone or browser subscribes to each machine's
  notifications one at a time, from that machine's own address (its pairing
  link, then Settings › Notifications there); a subscription made through one
  machine brings nothing from the others.
