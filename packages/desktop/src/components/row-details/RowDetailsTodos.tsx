import type { ReactElement } from "react";
import { CheckIcon, CircleDashedIcon } from "lucide-react";
import type { TodoProgress } from "@/api/generated";
import { TodoItems } from "@/components/TodoItems";
import { Skeleton } from "@/components/ui/skeleton";
import type { useFeatureRowDetails } from "@/hooks/useFeatureRowDetails";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { TodoItem } from "@/types/agent";
import { DetailsSection } from "./DetailsSection";
import { TodoBar } from "./TodoBar";

/** Entries at most, the counts included: past that they would push the messages under them out of sight. */
const MAX_ENTRIES = 8;

interface TodoWindow {
  shown: readonly TodoItem[];
  /** Done, and folded into their count. */
  done: number;
  /** Left to do, with no line to show them on. */
  more: number;
}

/**
 * A list too long to show whole keeps what is left to do, the todos under way
 * first; the ones done, then the ones that don't fit, come down to a count.
 */
function todoWindow(todos: readonly TodoItem[]): TodoWindow {
  if (todos.length <= MAX_ENTRIES) return { shown: todos, done: 0, more: 0 };
  const left = todos.filter((todo) => todo.status !== "completed");
  const done = todos.length - left.length;
  const room = MAX_ENTRIES - (done > 0 ? 1 : 0);
  if (left.length <= room) return { shown: left, done, more: 0 };
  const active = left.filter((todo) => todo.status === "in_progress");
  const pending = left.filter((todo) => todo.status !== "in_progress");
  const kept = new Set([...active, ...pending].slice(0, room - 1));
  const shown = left.filter((todo) => kept.has(todo));
  return { shown, done, more: left.length - shown.length };
}

/** The agent's todo list: how far it is, then its lines. */
export function RowDetailsTodos({
  details,
  progress,
}: {
  details: ReturnType<typeof useFeatureRowDetails>;
  progress: TodoProgress;
}): ReactElement {
  const { t } = useUiTranslation();
  const todos = details.data?.todos;
  const { done, total } = progress;
  return (
    <DetailsSection
      title={t("sidebar.details.todos", "Todos")}
      aside={
        <span
          className="font-mono text-xs font-semibold text-foreground tabular-nums"
          aria-label={t("sidebar.todo.progress", {
            done,
            count: total,
            defaultValue_one: "{{done}} of {{count}} todo done",
            defaultValue_other: "{{done}} of {{count}} todos done",
          })}
        >
          {done}
          <span className="font-normal text-muted-foreground">/{total}</span>
        </span>
      }
    >
      <TodoBar
        done={done}
        active={todos?.filter((todo) => todo.status === "in_progress").length ?? 0}
        total={total}
      />
      {todos && todos.length > 0 ? (
        <TodoList todos={todos} />
      ) : details.isLoading ? (
        <div className="space-y-1">
          {Array.from({ length: Math.min(total, MAX_ENTRIES) }, (_, line) => (
            <div key={line} className="flex h-5 items-center">
              <Skeleton className="h-3 w-3/4" />
            </div>
          ))}
        </div>
      ) : null}
    </DetailsSection>
  );
}

/** The lines themselves, and the two counts that stand for the ones left out. */
function TodoList({ todos }: { todos: readonly TodoItem[] }): ReactElement {
  const { t } = useUiTranslation();
  const { shown, done, more } = todoWindow(todos);
  return (
    <div className="space-y-1 [&_li>span]:line-clamp-2">
      {done > 0 && (
        <TodoCount
          icon={<CheckIcon className="text-[var(--acc-green)]" />}
          text={t("sidebar.details.todosDone", {
            count: done,
            defaultValue_one: "{{count}} done",
            defaultValue_other: "{{count}} done",
          })}
        />
      )}
      {shown.length > 0 && <TodoItems todos={shown} />}
      {more > 0 && (
        <TodoCount
          icon={<CircleDashedIcon className="text-muted-foreground/80" />}
          text={t("sidebar.details.todosLeft", {
            count: more,
            defaultValue_one: "{{count}} more to do",
            defaultValue_other: "{{count}} more to do",
          })}
        />
      )}
    </div>
  );
}

/** A line of the list that stands for several todos. */
function TodoCount({ icon, text }: { icon: ReactElement; text: string }): ReactElement {
  return (
    <p className="flex items-center gap-2 text-[12px] leading-5 font-medium text-muted-foreground tabular-nums [&_svg]:size-3 [&_svg]:shrink-0">
      {icon}
      {text}
    </p>
  );
}
