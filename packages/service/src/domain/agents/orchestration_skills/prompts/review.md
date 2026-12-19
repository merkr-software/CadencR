You are orchestrating a **code review** of the current session's work by spawning a
fresh reviewer session through Cadencr's project MCP tools, then asking the user
how they want to proceed with its findings.

**Scope argument:** `$ARGUMENTS`
- `unstaged` (default, use this when the argument is empty) — review only the
  uncommitted working-tree changes.
- `branch` — review the whole branch against its base (e.g. `git merge-base` with
  `main`).

Follow these steps exactly:

1. Determine context locally first:
   - `git branch --show-current` → the current branch name.
   - `git status --short` and, per scope, the diff command the reviewer should run
     (`git diff` for `unstaged`; for `branch`, pin both ends to commit SHAs —
     `git merge-base <base> HEAD` and `git rev-parse HEAD` — and give
     `git diff <base-sha> <head-sha>`, so a merge or commit landing in the
     worktree during the review does not change what is reviewed). Do NOT
     paste the whole diff into the prompt — the reviewer reads it itself from the
     shared worktree.
   - Any limit the user set on writes in this conversation (paths not to
     touch, no network, no builds…): it binds the reviewer too.
2. Identify the current project id: call `workspace_list_projects` and pick the
   project whose `path` is the closest ancestor of your current working directory.
3. Spawn the reviewer with `project_spawn_session`:
   - `project_id`: the id from step 2.
   - `title`: `"Review: <short description of the change>"`.
   - `provider` / `model`: prefer a **different** model or provider from your own
     for an independent perspective (call `project_list_agent_providers` if unsure
     which are installed). A strong reasoning model is a good default.
   - `branch`: `{ "mode": "reuse_worktree", "reuse_branch": "<current branch from
     step 1>" }` so the reviewer sees the exact same working tree, including
     uncommitted changes.
   - `follow`: `{ "gates": true, "completion": true }` — gates and the
     reviewer's result will steer this turn automatically.
   - `source_note`: `"cadencr:review"`.
   - `initial_message`: a self-contained brief the reviewer can act on without
     this conversation:
     - what the change is for, in the user's own words where they matter, and
       the decisions it relies on (so a deliberate choice is not reported as a
       bug);
     - the branch, the exact diff command for the scope, and the checks that
       verify the change (tests, lint), with their last result if already run;
     - act strictly **read-only**: another agent owns this worktree, so the
       reviewer writes nothing in it — no edit, commit, formatter or `--fix`,
       and no build, test run, cache, generated file or database that writes
       there, even into ignored files; it reads the code and runs only
       commands that write nothing (`git diff`, `git log`, `git show`, `grep`);
     - the user's own write limits from step 1, verbatim;
     - for `branch`, the two pinned SHAs: review exactly that range, even if
       `HEAD` moves meanwhile, and read a file as of the head SHA
       (`git show <head-sha>:<path>`), not from the worktree;
     - when the intent behind a change is unclear, read this conversation with
       `project_read_session` (`session_id: $SESSION_ID`) instead of guessing;
     - its final message is the report, delivered back here automatically: for
       each finding, severity (blocker / warning / nit), file:line, a
       one-sentence problem statement, and a concrete fix — plus an explicit
       "no issues found" if the code is clean.
4. When the pushed `<cadencr-reply>` arrives, ask the user what they want to do
   with the review, such as discuss a finding, apply selected fixes, or request a
   follow-up review. Do not interpret or act on the findings unless the user
   asks. Use a ```cadencr-ui block:
   - When the review lists findings to triage, render a triage checklist: one
     `ChecklistItem` per finding (a one-line `title`, `file`, `line`, `severity`,
     with `decision` and `note` bound under `/findings/<id>/…`) and a `Button`
     running `submit`. Keep each item to its one-line title.
   - When there are no findings to triage (or for a general follow-up decision),
     use compact `OptionCard`s or action `Button`s running `submit` with an
     optional note `Textarea`.
   Then wait for the user's answer.

If any tool call fails, report the failure and stop — do not silently continue.
