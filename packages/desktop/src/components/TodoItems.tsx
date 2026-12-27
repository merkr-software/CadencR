import type { ReactElement } from "react";
import { CheckIcon, CircleIcon, Loader2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TodoItem } from "@/types/agent";

/** The agent's todos, one line each: done, under way (as the agent words it), still to do. */
export function TodoItems({ todos }: { todos: readonly TodoItem[] }): ReactElement {
  return (
    <ul className="space-y-1">
      {todos.map((todo, i) => (
        <li
          key={i}
          data-todo-status={todo.status}
          aria-current={todo.status === "in_progress" ? "step" : undefined}
          className={cn(
            "flex items-start gap-2 text-[12px] leading-5",
            // The one under way, before the ones it leaves behind or has yet to reach.
            todo.status === "in_progress" &&
              "-mx-1.5 rounded-sm bg-[color-mix(in_oklab,var(--acc-yellow)_12%,transparent)] px-1.5 font-medium",
          )}
        >
          {todo.status === "completed" ? (
            <CheckIcon className="mt-1 size-3 shrink-0 text-[var(--acc-green)]" />
          ) : todo.status === "in_progress" ? (
            <Loader2Icon className="mt-1 size-3 shrink-0 animate-spin text-[var(--acc-yellow)]" />
          ) : (
            <CircleIcon className="mt-1 size-3 shrink-0 text-muted-foreground/80" />
          )}
          <span
            className={cn(
              "min-w-0 break-words",
              todo.status === "completed" && "text-muted-foreground line-through",
              todo.status === "in_progress" && "text-foreground",
              todo.status === "pending" && "text-muted-foreground",
            )}
          >
            {todo.status === "in_progress" && todo.activeForm ? todo.activeForm : todo.content}
          </span>
        </li>
      ))}
    </ul>
  );
}
