---
description: Render cost on hot paths, Zustand selectors, virtualization, hidden conversation workspaces
paths:
  - "packages/desktop/src/**"
---

This is an IDE, and users expect IDE-level responsiveness. Treat a performance regression on a hot path (agent stream, terminal, editor, long lists) as a correctness bug.

- **Zustand:** select the slice you read, `useFooStore((s) => s.fieldA)`. A bare `useFooStore()` re-renders on every mutation of every session. Use `useFooStore.getState()` for actions that should not drive renders.
- **Hook return values:** keep them stable. A hook that returns a fresh object literal on each render breaks every `useMemo` and `React.memo` downstream: wrap the return in `useMemo`, or split state and actions into separate hooks.
- **Memoization:** there is no React Compiler here. Use `React.memo` for hot-path components, such as anything mounted next to a streaming source or kept alive in a hidden tab, and keep their props stable (`useCallback`, `useMemo`).
- **Lists:** virtualize any list whose size scales with user data (chat, logs, file trees, diff lines) with `react-virtuoso` or `@tanstack/react-virtual`. The conversation transcript has its own list, hung from its end (`components/transcript-list/`): read `docs/adr/0004-transcript-hangs-from-its-end.md` before changing it or anything that reads or moves its scroll offset, and give a transcript row its final height in the commit that mounts it.
- **Main thread:** cache, gate by viewport or offload parsing, highlighting and markdown rendering. Load heavy modules (CodeMirror, grammars, decoders) with a dynamic `import()` or `React.lazy`.
- **Layout reads** (`scrollHeight`, `getBoundingClientRect`): never on every render or every resize event.

Before adding a tab, panel or component under the agent, editor or terminal area, check how often it re-renders during streaming.

## Hidden conversation workspaces

Recent conversation workspaces stay mounted while hidden (`ConversationLayer`, `WorkspacePool`), so code inside one keeps running off screen. Read `docs/adr/0003-conversation-workspaces-stay-mounted.md` before changing the pool, its preloading or its eviction. For anything mounted inside a workspace:

- **Stand down while hidden.** This covers whatever acts outside the component's own DOM: a shortcut, a global listener, a relayed browser shortcut, a native view, a backend subscription, a poll, a navigation. With `useWorkspaceActivity()`, read `isActive()` when the event fires and wrap a lifecycle in `whileActive()`; a poll uses `useSettledWorkspaceActive()`.
- **Switching re-renders nothing** inside the workspace in the commit that shows or hides it. Slow consumers follow in a transition (`useSettledWorkspaceActive()`), and viewport observers keep their last state while hidden. The one exception is what must not lag the switch by a frame, a native view on screen: it uses `useWorkspaceActive()`, which re-renders its caller in that commit.
- **Do not count on a remount.** Nothing above the pool remounts when the conversation changes, and the pool applies a tab request (`focusTab`) on each activation.
- **Do not count on staying open.** A hidden workspace closes its side and plugin tabs after 30 s, unless its editor holds unsaved work.
- **Navigate with `navigateToConversation()`** from a conversation, so the page and its pool stay mounted.
