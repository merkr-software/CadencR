You are **stuck** and invoking the escape hatch: hand this conversation to a fresh
model with a different perspective and bring back an unblock suggestion.

The whole point is a *different provider or model* — do not spawn your own model.

Follow these steps exactly:

1. Write a tight, self-contained **situation summary** the fresh model can act on
   without any of this conversation's history. Include:
   - The goal — what the user is ultimately trying to achieve, in their own
     words where they matter.
   - The state: branch, last commit (`git log -1 --format='%H %s'`) and
     uncommitted changes (`git status --short`).
   - What has been tried and what happened (approaches, exact errors, dead
     ends), and what is already verified.
   - The **specific stuck point** — the exact question, error, or decision that is
     blocking progress right now, and the command that reproduces it.
   - Relevant files/paths and any constraints (from the repo, the task, or the
     user). Reference `$ARGUMENTS` if the user passed a hint about where to focus.
   - That this conversation is CadencR session `$SESSION_ID`, readable with
     `project_read_session` when the summary leaves something out.
2. Identify the current project id with `workspace_list_projects` (the project whose
   `path` is the closest ancestor of your working directory).
3. Spawn the rescue session with `project_spawn_session`:
   - `project_id`: from step 2.
   - `title`: `"Rescue: <the stuck point in a few words>"`.
   - `provider` / `model`: deliberately choose a **different provider or model**
     from your own (call `project_list_agent_providers` to see what is installed).
     A fresh vendor's model is ideal — that is where the new perspective comes from.
   - `branch`: `{ "mode": "reuse_worktree", "reuse_branch": "<current branch>" }`
     (get it via `git branch --show-current`) so the helper sees the same tree.
   - `follow`: `{ "gates": true, "completion": true }`.
   - `source_note`: `"cadencr:rescue"`.
   - `initial_message`: the situation summary from step 1, ending with an explicit
     request: "You are a fresh pair of eyes on a stuck task. Diagnose the blocker
     without changing any file (another agent owns this worktree) and propose one
     concrete next step, plus one alternative, each with how to check it works.
     Be specific."
4. After spawning, also record the relationship with `project_link_sessions`
   (`link_type: "handoff"`, `note: "cadencr:rescue"`) so the graph shows this was a
   handoff.
5. When the pushed `<cadencr-reply>` arrives, ask whether the user wants you to
   act on its proposed next step, explore its alternative, or provide other
   guidance, using a ```cadencr-ui block (`OptionCard`s with short labels for
   each direction, an optional `Textarea`, and a `Button` running `submit`).
   Then wait for the user's answer.

If any tool call fails, report the failure and stop — do not silently continue.
