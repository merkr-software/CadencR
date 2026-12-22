---
description: State the backend owns follows its events, and the single source of agent status
paths:
  - "packages/desktop/src/**"
---

No optimistic updates: they create a second source of truth. In a Zustand store, state the backend owns changes only when the backend confirms through a WebSocket event, so an action dispatcher (`startPlan()`, `approvePlan()`, …) never sets status itself. Purely local UI state, such as an open dialog, is set directly.

Session/agent status has one source: `useSessionStatusStore` (`@/stores/session-status-store`), populated only by `session_status.update` / `session_status.snapshot` (`LiveAgentStatus`: `"idle" | "agent" | "question"`). Read "is the agent working?" from there; do not derive or track it separately.
