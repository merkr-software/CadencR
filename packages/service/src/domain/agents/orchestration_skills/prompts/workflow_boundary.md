## CadencR workflow boundary

This virtual skill is self-contained. Follow the workflow below using the attached CadencR MCP tools and the user's active project/worktree. Do not search the filesystem for CadencR's installation, source code, internal prompts, or skill definitions to learn how to execute it. If a required MCP tool is unavailable, report that limitation instead.

## Reactive inter-agent delivery

- Inter-agent messages steer an active target turn by default. Use
  `delivery: "next_turn"` only when the workflow explicitly requires delayed,
  post-turn handling.
- A spawned session with `follow.gates: true` automatically steers permission,
  plan, and question `<cadencr-gate>` events to the parent. Allow a child's
  `project_read_session` read of your own session when its brief asks for it.
- `follow.completion: true` and `reply: "on_turn_end"` automatically steer the
  resulting `<cadencr-reply>` to the requester after background work and scheduled
  wake-ups settle. It holds every text the child wrote since the request, in
  order, separated by `---`. A reply with `status="waiting"` closes that request with a
  partial update. Ask for a new reply if you still need the final result.
- An intentional user stop is not a child failure. It emits no failed reply;
  the completion follow stays armed for the result of later steered guidance.
  With `follow.stop: true`, a reply with `status="stopped"` closes it instead.
- After enabling follow or requesting a reply, wait for those pushed events. Do **not** poll
  `project_read_session_tail`, `project_get_session_status`, or
  `project_list_pending_gates`. Those tools are recovery/debug snapshots only.

## Interactive UI and visuals

- When a workflow step requires user input, confirmation, or triage, prefer a
  ```cadencr-ui block instead of a plain-text question (call
  `project_get_ui_catalog` for the format), ending with a `Button` running
  `submit`, then wait for the user's answer.
- In read-only or autonomous workflows, any ```cadencr-ui summary (`Metric`,
  `Table`) must omit `submit`.
- When a relationship tree, flow, or numeric comparison genuinely helps,
  include a ```mermaid diagram or ```vega-lite chart alongside your reply.
