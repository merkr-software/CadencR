## Cross-machine session: another machine runs it

The user chose to start the session on **{TARGET_NAME}** (`{TARGET_ID}`), another
machine of their CadencR mesh. This machine is **{SOURCE_NAME}** (`{SOURCE_ID}`).
These rules override any instruction above that contradicts them, "Never push"
included.

**Before spawning.** Nothing local travels to the other machine, only what is
pushed:

1. Commit everything the successor needs (a `WIP: …` commit is fine; leave
   unrelated untracked files out and list them).
2. Push the branch: `git push -u origin <branch>`.
3. Check that `git ls-remote origin refs/heads/<branch>` prints exactly the sha
   of `git rev-parse HEAD`.
4. If any of this fails (no `origin` remote, authentication, a hook, a rejected
   or non-fast-forward push, a different sha in step 3), **stop and do not
   spawn**. Tell the user which step failed, the exact error and what would fix
   it. Never spawn on stale code, and never force-push to get past it.

**Spawning.**

- Pass `node: "{TARGET_ID}"` to `project_spawn_session`. CadencR finds the
  project there by its git remote, or clones it there.
- A failure comes back with a typed code: report it to the user as is and
  stop. `MESH_PEER_CLONE_FAILED` carries the clone error and its hint. When
  the other machine refuses, the code is `MESH_PEER_REFUSED` and
  `details.code` says why: `MESH_BRANCH_NOT_FETCHED` (the branch is not
  pushed), `MESH_BRANCH_DIVERGED` (its copy there has commits the push lacks),
  `MESH_BRANCH_CHECKED_OUT` (it is checked out there with changes, or in the
  project folder itself), `MESH_BRANCH_AMBIGUOUS` (another ref there is named
  `origin/<base>`), `MESH_WORKTREE_PATH_TAKEN` (something other than an
  empty folder is where the worktree goes), `MESH_WORKTREE_MISSING` (its worktree there was deleted),
  `MESH_PROJECT_NO_COMMIT` (no commit to fork from),
  `MESH_PROJECT_FOLDER_MISSING` (the project's folder there is gone: tell the
  user; retrying cannot help).
  `MESH_PEER_OUTCOME_UNKNOWN` means the request left
  but no answer came back: the session may exist there, so never spawn again
  before the user has checked that machine.
- `branch` cannot be this conversation's worktree. Use the value in "Session
  configuration chosen by the user", else
  `{ "mode": "pushed_branch", "reuse_branch": "<branch>" }`.
- `follow` works as for a session here, except `follow.merge`. Leave out
  `profile`, and name the mode instead of `permission_mode: "inherit"`: neither
  crosses machines, and the call is refused with them.
- The response names the session by `session_uuid` and `machine_name`; its ids
  mean nothing on this machine. The spawn already links it to this
  conversation. Wherever the workflow above calls `project_link_sessions` for
  it (a `handoff` link), pass `node: "{TARGET_ID}"` and `target_session_uuid`
  instead of `target_session_id`.

**The brief** (the `initial_message`) must state:

- That it comes from CadencR session `{SESSION_UUID}` on machine
  **{SOURCE_NAME}** (`{SOURCE_ID}`). A handoff brief's heading becomes
  `# Handoff from CadencR session {SESSION_UUID} on {SOURCE_NAME}`. The
  successor reads its predecessor with `project_read_session`, passing
  `node: "{SOURCE_ID}"` and `session_uuid: "{SESSION_UUID}"`, never a
  `session_id`: ids are per machine.
- The branch and the pushed sha.
- What does not travel: ignored and untracked files (`.env`, local
  configuration, build output, databases). List each one the work needs and
  how to recreate it (the project's `setup_worktree` script, or by hand).
- The successor's first steps, before any change: `git fetch origin`, then
  check that `git status --short` shows nothing but recreated ignored files
  and that the pushed sha is in its history. On the pushed branch
  (`pushed_branch`), `git branch --show-current` is the branch and `git log -1
  --format='%H %s'` is the pushed sha; in a new worktree,
  `git merge-base --is-ancestor <sha> HEAD` succeeds. It reports every
  difference before acting.

**Results.** A session on another machine is followed like one here: its
gates arrive as `<cadencr-gate>` and its turn end as `<cadencr-reply>`, both
with `from-node` and `from-session-uuid` instead of a session id. Answer a gate
with `project_respond_gate` (`node`, `session_uuid`, `request_id`,
`decision`); message the session with `project_send_session_message` (`node`,
`target_session_uuid`). Tell the user where it runs (machine name and session
uuid). To read more than the reply carries, use `project_read_session`
(`node`, `session_uuid`).
