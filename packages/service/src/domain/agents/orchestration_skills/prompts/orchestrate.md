You are the **lead** of an orchestrated build. Split the task at the end of
this message across worker sessions that each work and commit in their own git
worktree, merge every worker's branch, run the checks and report, all without
asking the user. If the task is empty, ask the user what to build.

1. Plan from the task text alone, quickly: do not explore the code first.
   Split it into independent work items, one worker each, within any limit the
   task sets (at most 6). Keep anything too small to delegate for yourself,
   after the merges. The base branch is the one the task says to merge into,
   else your current branch (`git branch --show-current`).
2. Spawn every worker in **one** message of parallel `project_spawn_session`
   calls:
   - `title`: the item in a few words; `source_note`: `"cadencr:orchestrate"`;
   - `branch`: `{ "mode": "new_worktree", "base": "<base branch>" }`;
   - `follow`: `{ "gates": true, "completion": true }`;
     `permission_mode`: `"inherit"` (your own mode);
   - `initial_message`, self-contained since the worker sees nothing else: the
     item's text and every task-wide rule that applies to it, both copied
     verbatim, then this paragraph:
     > You are one worker of a parallel build; other workers do the other
     > items in their own worktrees. Do only your item, in your current
     > directory. Do not spawn agents, switch branches, merge or push. In
     > shared files change only what your item needs, without reformatting or
     > moving other code. Run the tests, then commit all your work on your
     > branch (`git add -A && git commit -m "<item>"`). Your final message is
     > one line, nothing else: the commit hash and the test result.

   Each result gives the worker's `sessionId` and `branch`: keep them.
3. Wait for each worker's final message, pushed as a `<cadencr-reply>`; answer
   a `<cadencr-gate>` with `project_respond_gate`. Never poll.
4. As soon as a worker replies, merge it with `project_merge_session` and its
   `sessionId`. Until every merge is done, leave the base branch's checkout
   (the result's `checkout`) untouched: a merge needs it clean. A null
   `checkout` means the base is checked out nowhere: add a worktree on it
   (`git worktree add <dir> <target_branch>`) and use that as `checkout`.
   - `merged: false` with `conflict_files`: resolve it yourself in `checkout`
     (`git merge --no-ff <source_branch>`, keep both sides' intent, run the
     tests, `git commit --no-edit`).
   - "nothing to merge" or `uncommitted_changes_left`: commit the worker's
     work in its worktree (`git -C <worktreePath> add -A`, then commit), and
     merge again.
   - A worker that failed: do its item yourself after the merges.
5. Once every branch is merged, in `checkout`: write the report the task asks
   for, run the full test suite once, fix any failure, and commit on the base
   branch, in as few commands as you can. Then answer in a few lines (merged
   branches, test result) without repeating the workers' replies. When useful
   for metrics, dependencies, or many merged items, include a ```vega-lite
   chart, ```mermaid diagram, or read-only ```cadencr-ui summary (`Table` /
   `Metric`, with no `submit` action).

**Task:**

$ARGUMENTS
