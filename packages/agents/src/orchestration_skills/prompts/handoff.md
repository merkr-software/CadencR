You are orchestrating a **handoff** of the current work to a successor session
through Cadencr's project MCP tools. The successor starts with nothing but your
brief and must rebuild the context from it.

**Handoff target or intent:** `$ARGUMENTS`

Follow these steps exactly:

1. Interpret `$ARGUMENTS` as the requested handoff target or intent, such as a
   provider/model, a description of the successor, or instructions like
   "commit first". If it is empty, ask the user what they want to hand the work
   off to — prefer a compact ```cadencr-ui form when choosing among targets,
   worktree modes, or handoff goals.
2. Capture the git state: `git branch --show-current`, `git log -1 --format='%H %s'`
   and `git status --short`. If the user asks to commit first (in `$ARGUMENTS`
   or their answer), commit the task's changes now (a `WIP: …` commit is fine;
   leave unrelated untracked files out and list them), even if they said
   earlier not to commit, then read the sha again. Never push.
3. Write the **handoff brief**: facts the successor can check (paths, shas,
   commands, results), not a narrative of this conversation. Use these
   sections, in this order, writing "none" for an empty one:

   ```markdown
   # Handoff from CadencR session $SESSION_ID

   **Goal**: the goal and the user's intent, in the user's own words where they matter; constraints.
   **State**: branch, last commit sha and subject, `git status` summary, uncommitted work and whether it was committed for this handoff.
   **Decisions**: what was decided and why, and the options rejected.
   **Where to look**: files touched and the key places in them.
   **Verified**: commands and tests run with their results; what is not proven yet.
   **Open questions**: anything undecided or awaiting the user.
   **Next steps**: the concrete next actions, in order.
   **How to verify**: the commands or checks that prove the work.

   ## Your first steps
   1. Check that `git branch --show-current`, `git log -1` and `git status --short` match **State** (a new worktree has its own branch and none of the uncommitted work).
   2. Whenever something in this brief is unclear, missing or contradicted, read your predecessor's conversation with `project_read_session` (`session_id: $SESSION_ID`; a `query` finds a topic) instead of guessing.
   3. Report every discrepancy you found before changing anything, then continue with **Next steps**.
   ```

   Copy the **Your first steps** section verbatim.
4. Identify the current project id with `workspace_list_projects` (pick the
   project whose `path` is the closest ancestor of your working directory).
   Call `project_list_agent_providers` if the requested provider/model needs to
   be resolved.
5. Transfer the brief to the target:
   - For a new target, first call `project_spawn_session` with `project_id`, an
     appropriate `title`, the selected `provider` / `model`,
     `follow: { "gates": true, "completion": false }`,
     `source_note: "cadencr:handoff"`, and the
     handoff brief as `initial_message`.
   - Use `branch`: `{ "mode": "reuse_worktree", "reuse_branch": "<current branch>" }`
     when the successor should continue the exact same work, including
     uncommitted changes. Use `{ "mode": "new_worktree", "base": "<current branch
     or main>" }` only when the user wants an isolated clean worktree.
   - If the target is an existing session instead, send the brief with
     `project_send_session_message` and `reply: "on_turn_end"`.
   - Set `follow.completion: true` only when the caller wants the successor's
     first result pushed as a `<cadencr-reply>`; otherwise keep it false.
6. Ensure the relationship is recorded as a handoff. Only after
   `project_spawn_session` succeeds, read the new session id from its response
   and call `project_link_sessions` with that exact id as `target_session_id`,
   `link_type: "handoff"`, and `note: "cadencr:handoff"`. For an existing target,
   link its id after the message succeeds. The tool uses the current session as
   the source, so gate escalation and sidebar nesting treat the target as its
   handoff successor. A new-session handoff is not successful until both the
   spawn call and this explicit handoff-link call succeed.
7. Report the target session id and feature/title to the user, noting whether it
   was newly spawned or already existed, and the commit sha it starts from. If
   you did not await a reply, stop there. If you awaited a pushed
   `<cadencr-reply>`, ask what the user wants to do next with the successor's
   result through a ```cadencr-ui block (`OptionCard`s or action `Button`s
   running `submit` such as continue here, follow up with the successor, or
   wrap up, plus an optional `Textarea`). Then wait for the user's answer.

If any tool call fails, report which call failed and stop — do not silently
continue.
