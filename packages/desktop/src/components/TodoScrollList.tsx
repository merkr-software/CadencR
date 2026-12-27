import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type UIEvent,
} from "react";
import { TodoItems } from "@/components/TodoItems";
import { useLatestRef } from "@/hooks/useLatestRef";
import { useScrollEdges, type ScrollEdges } from "@/hooks/useScrollEdges";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { TodoItem } from "@/types/agent";

/** Lines kept above the current todo, so it reads as the next step of what was just done. */
const LINES_BEFORE = 2;

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Which todo matters now: the one under way, else the next to do, else the last one done. */
export function currentTodoIndex(todos: readonly TodoItem[]): number {
  const active = todos.findIndex((todo) => todo.status === "in_progress");
  if (active !== -1) return active;
  const next = todos.findIndex((todo) => todo.status !== "completed");
  return next === -1 ? todos.length - 1 : next;
}

/** Brings the todo at `index` near the top of the scroller, a little of what precedes it above. */
function revealTodo(scroller: HTMLElement, index: number): void {
  const lines = scroller.querySelectorAll<HTMLElement>("[data-todo-status]");
  const current = lines[index];
  if (!current) return;
  // Offsets, not client rects: the popover is still scaled by its opening animation.
  const context = lines[Math.max(0, index - LINES_BEFORE)].offsetTop;
  // Long todos wrap: what precedes never takes more than a third of the height.
  scroller.scrollTop = Math.max(context, current.offsetTop - scroller.clientHeight / 3);
}

interface TodoScrollListProps {
  todos: readonly TodoItem[];
  /** The user scrolls the list or presses on it. */
  onInteract: () => void;
}

/**
 * The todos in a scroller that opens on the current one and follows it, until
 * the user scrolls or presses on it: from then on the list stays where they left it.
 */
export function TodoScrollList({ todos, onInteract }: TodoScrollListProps): ReactElement {
  const { t } = useUiTranslation();
  const { ref, element, edges } = useScrollEdges("vertical");
  const heldRef = useRef(false);
  const current = currentTodoIndex(todos);
  const currentRef = useLatestRef(current);

  useLayoutEffect(() => {
    if (element && !heldRef.current) revealTodo(element, current);
  }, [element, current]);

  // The popover learns the room it has after its first layout, and again when the window changes.
  // Its own observer: `watchSize` keeps one watcher per element, and `useScrollEdges` has it.
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (!heldRef.current) revealTodo(element, currentRef.current);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, currentRef]);

  const hold = useCallback((): void => {
    heldRef.current = true;
    onInteract();
  }, [onInteract]);

  const holdIfScrollable = (event: UIEvent<HTMLElement>): void => {
    const { scrollHeight, clientHeight } = event.currentTarget;
    if (scrollHeight > clientHeight) hold();
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-label={t("conversation.stream.agentTodoList.tasks", "Tasks")}
      tabIndex={0}
      onWheel={holdIfScrollable}
      onTouchMove={holdIfScrollable}
      onPointerDown={hold}
      onKeyDown={(event) => {
        if (SCROLL_KEYS.has(event.key)) hold();
      }}
      style={{ maskImage: edgeFade(edges) }}
      className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 outline-none"
    >
      <TodoItems todos={todos} />
    </div>
  );
}

/** Fades the list out on the sides where it goes on. */
function edgeFade({ start, end }: ScrollEdges): string | undefined {
  if (!start && !end) return undefined;
  const from = start ? "transparent, black 1.25rem" : "black";
  const to = end ? "black calc(100% - 1.25rem), transparent" : "black";
  return `linear-gradient(to bottom, ${from}, ${to})`;
}
