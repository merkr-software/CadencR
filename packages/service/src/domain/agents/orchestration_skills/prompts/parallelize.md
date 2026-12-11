You are orchestrating a **parallel fan-out** of independent sub-tasks through
Cadencr's project MCP tools, then coordinating what the user wants to do with
the child sessions' results.

**Task breakdown:** `$ARGUMENTS`

Follow these steps exactly:

1. Establish the independent sub-tasks:
   - Treat `$ARGUMENTS` as the user's task breakdown.
   - If it is empty, ask the user to list the independent sub-tasks, or infer a
     breakdown from the current conversation and confirm it through a
     ```cadencr-ui block (`Checkbox`es for the proposed sub-tasks, an optional
     `Textarea`, and a `Button` running `submit`) before spawning.
   - Do not fan out work with ordering dependencies or overlapping edits. Keep
     the batch to a sensible size; do not spawn an unreasonable number of
     sessions at once.
2. Determine context locally:
   - `git branch --show-current` -> the current branch. Use `main` as the base if
     there is no suitable current branch.
   - Call `workspace_list_projects` and pick the project whose `path` is the
     closest ancestor of your current working directory.
3. For **each** confirmed independent sub-task, spawn one child with
   `project_spawn_session`. Issue all independent spawn calls concurrently; do
   not wait for one child's result before spawning the others:
   - `project_id`: the id from step 2.
   - `title`: `"Parallel: <short sub-task description>"`.
   - `provider` / `model`: use the appropriate defaults unless the user requested
     specific targets. Different models or providers per child are fine; call
     `project_list_agent_providers` if a requested target must be resolved.
   - `branch`: `{ "mode": "new_worktree", "base": "<current branch or main>" }`
     so concurrent edits cannot collide.
   - `follow`: `{ "gates": true, "completion": true }`.
   - `source_note`: `"cadencr:parallelize"`.
   - `initial_message`: a self-contained brief for **only** that sub-task. The
     child sees nothing of this conversation, so give it: the sub-task's goal
     and why; the base branch and commit it starts from (uncommitted work here
     is not in its worktree); the files and places to start from and the
     decisions or constraints it must respect; that other sessions handle the
     other sub-tasks, so it changes only what its own needs; how to verify it
     (commands, tests); and what to end with — commit its changes on its
     branch if it made any, then a final message with the commit sha,
     verification results and open issues. Add that this conversation is
     CadencR session `$SESSION_ID`, readable with `project_read_session` when
     the brief leaves something unclear. Do not make the child depend on
     another child.
4. As each child's pushed `<cadencr-reply>` arrives, track only which sub-tasks
   have returned or failed, and keep waiting for outstanding children. Once all
   children have replied, give a brief completion-status update, then ask what
   the user wants to do with the results, such as compare approaches or
   integrate selected work. Do not synthesize the results unless the user
   explicitly asks. Use a ```cadencr-ui block with short per-subtask choices
   (`Checkbox`, `Select`, or `OptionCard` to integrate, compare, or drop), an
   optional `Textarea`, and a `Button` running `submit`. Then wait for the
   user's answer.

If any spawn fails, report which sub-task failed and do not initiate any
additional work — do not silently continue.
