import type { ReactElement } from "react";
import { CheckIcon } from "lucide-react";
import { TodoBar } from "@/components/row-details/TodoBar";
import { TodoItems } from "@/components/TodoItems";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import type { SessionEntry } from "@/stores/ws-session-types";
import type { TodoItem } from "@/types/agent";
import { HOME_INDENT_CLASS } from "./home-row";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomeMore, HomeSection, type HomeSectionProps } from "./HomeSection";

/** Tasks left to do before the rest folds. */
const FOLDED_ROWS = 6;

const NO_TODOS: readonly TodoItem[] = [];

function todosSlice(entry: SessionEntry | undefined): { todos: readonly TodoItem[] } {
  return { todos: entry?.todos ?? NO_TODOS };
}

/** The shared list, on Home's rails: its marks centered under the section's icon. */
const LIST_CLASS = "[&_li]:gap-2.5 [&_li]:text-[12.5px] [&_li>span]:line-clamp-2 [&_li>svg]:ml-0.5";

/** The agent's todo list, live: what is done in one line, then what is under way and left to do. */
export function HomeTasks({ conversation, navigation }: HomeSectionProps): ReactElement {
  const { t } = useUiTranslation();
  const { featureId, sessionKey } = conversation;
  const { todos } = useWorkspaceSessionSelector(sessionKey, todosSlice);
  const [all, toggleAll] = useHomeDetail(featureId, "all-tasks");
  const [doneShown, toggleDone] = useHomeDetail(featureId, "done-tasks");
  const done = todos.filter((todo) => todo.status === "completed");
  const left = todos.filter((todo) => todo.status !== "completed");
  return (
    <HomeSection
      id="tasks"
      count={
        <span
          aria-label={t("sidebar.todo.progress", {
            done: done.length,
            count: todos.length,
            defaultValue_one: "{{done}} of {{count}} todo done",
            defaultValue_other: "{{done}} of {{count}} todos done",
          })}
        >
          {done.length}/{todos.length}
        </span>
      }
      openLabel={t("workspace.home.showInConversation", "Show the conversation")}
      onOpen={navigation.showAgent}
    >
      <div className={cn(HOME_INDENT_CLASS, "py-1")}>
        <TodoBar
          done={done.length}
          active={left.filter((todo) => todo.status === "in_progress").length}
          total={todos.length}
        />
      </div>
      <div className={LIST_CLASS}>
        {done.length > 0 && (
          <HomeDisclosure
            open={doneShown}
            onToggle={toggleDone}
            summary={
              <>
                <CheckIcon aria-hidden className="ml-0.5 size-3 shrink-0 text-[var(--acc-green)]" />
                <span className="pl-0.5 text-muted-foreground">
                  {t("sidebar.details.todosDone", {
                    count: done.length,
                    defaultValue_one: "{{count}} done",
                    defaultValue_other: "{{count}} done",
                  })}
                </span>
              </>
            }
          >
            <TodoItems todos={done} />
          </HomeDisclosure>
        )}
        <TodoItems todos={left.slice(0, all ? left.length : FOLDED_ROWS)} />
        <HomeMore open={all} hidden={left.length - FOLDED_ROWS} onToggle={toggleAll} />
      </div>
    </HomeSection>
  );
}
