import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { CheckIcon, Loader2Icon } from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactElement,
} from "react";
import type { TodoItem } from "@/types/agent";
import { TodoScrollList } from "@/components/TodoScrollList";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useWorkspaceActivity } from "@/components/workspace-pool/workspace-activity";
import { isAgentFocusLetterKey } from "@/hooks/useAgentLetterFocus";
import { useDebouncedCallback } from "@/hooks/useDebouncedCallback";

interface AgentTodoListProps {
  todos: TodoItem[];
  chipClass?: string;
  /** `instrument`: the composer card's quiet instrument row (no tinted chip). */
  variant?: "chip" | "instrument";
}

/** Milliseconds the popover stays open after an automatic, todo-change-triggered open. */
const AUTO_OPEN_DURATION_MS = 3000;

/** The task count: a rose chip, or a plain instrument in the composer row. */
const TodoTrigger = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & {
    completed: number;
    total: number;
    inProgress: boolean;
    chipClass?: string;
    variant: "chip" | "instrument";
  }
>(function TodoTrigger({ completed, total, inProgress, chipClass, variant, ...props }, ref) {
  const { t } = useUiTranslation();
  const instrument = variant === "instrument";
  return (
    <button
      {...props}
      ref={ref}
      type="button"
      aria-label={t(
        "conversation.stream.agentTodoList.tasksOfDone",
        "Tasks: {{completed}} of {{total}} done",
        { completed, total },
      )}
      className={
        instrument
          ? "composer-instrument gap-1.5 tabular-nums text-foreground/80"
          : cn(chipClass, "bg-rose-500/15 text-rose-400 hover:bg-rose-500/25")
      }
    >
      {inProgress ? (
        <Loader2Icon
          className={cn("size-3 animate-spin", instrument && "text-[var(--acc-yellow)]")}
        />
      ) : (
        <CheckIcon className={cn("size-3", instrument && "text-[var(--acc-green)]")} />
      )}
      <span>
        {completed}/{total}
      </span>
    </button>
  );
});

export function AgentTodoList({
  todos,
  chipClass,
  variant = "chip",
}: AgentTodoListProps): ReactElement {
  const { t } = useUiTranslation();
  const completed = todos.filter((t) => t.status === "completed").length;
  const total = todos.length;
  const inProgress = todos.find((t) => t.status === "in_progress");

  const [open, setOpen] = useState<boolean>(false);
  const seenTodosRef = useRef<TodoItem[]>(todos);
  // The user opened the list, or took hold of one that opened by itself: only they close it.
  const heldRef = useRef<boolean>(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activity = useWorkspaceActivity();
  const autoClose = useDebouncedCallback(() => setOpen(false), AUTO_OPEN_DURATION_MS);

  // Auto-open for AUTO_OPEN_DURATION_MS on every todos-reference change (skips initial mount),
  // unless the user already has the list open: closing it would cut their reading short.
  // The session store only publishes a new todos array when a TodoWrite block mutates.
  useEffect(() => {
    if (seenTodosRef.current === todos) return;
    seenTodosRef.current = todos;
    // A conversation kept mounted but hidden would open its list over the one on screen.
    if (heldRef.current || !activity.isActive()) return;
    setOpen(true);
    autoClose();
  }, [todos, activity, autoClose]);

  // Respect manual interaction: any user-driven open/close clears the pending auto-close,
  // so the popover doesn't fight the user.
  const handleOpenChange = (next: boolean): void => {
    autoClose.cancel();
    heldRef.current = next;
    setOpen(next);
  };

  const hold = useCallback((): void => {
    // The list still takes events while it fades out.
    if (!open) return;
    autoClose.cancel();
    heldRef.current = true;
  }, [open, autoClose]);

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <TodoTrigger
          ref={triggerRef}
          completed={completed}
          total={total}
          inProgress={!!inProgress}
          chipClass={chipClass}
          variant={variant}
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        collisionPadding={12}
        // A list the user opened takes the focus, so the keyboard scrolls it; one that
        // opens by itself leaves the focus where the user is typing.
        onOpenAutoFocus={(event) => {
          if (!heldRef.current) event.preventDefault();
        }}
        // A letter goes to the prompt (`useAgentLetterFocus`), which leaves alone what is
        // typed inside a popover: from the count it takes it, and the list closes.
        onKeyDown={(event) => {
          if (isAgentFocusLetterKey(event.nativeEvent)) triggerRef.current?.focus();
        }}
        // Back to the count only when the focus went away with the list.
        onCloseAutoFocus={(event) => {
          if (document.activeElement !== document.body) event.preventDefault();
        }}
        className="flex max-h-[min(24rem,var(--radix-popover-content-available-height,24rem))] w-auto max-w-[min(640px,90vw)] flex-col overflow-hidden p-0 has-focus-visible:border-primary/60"
      >
        <p className="flex shrink-0 items-baseline justify-between gap-4 px-3 pt-3 pb-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("conversation.stream.agentTodoList.tasks", "Tasks")}
          <span aria-hidden className="tabular-nums">
            {completed}/{total}
          </span>
        </p>
        <TodoScrollList todos={todos} onInteract={hold} />
      </PopoverContent>
    </Popover>
  );
}
