import {
  memo,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
} from "react";
import { CheckIcon, RssIcon } from "lucide-react";
import type { Feature } from "@/api/generated";
import { ActivityTime } from "@/components/ActivityTime";
import { ProjectBadge } from "@/components/ProjectBadge";
import { AgentCardStatusGlyph } from "@/components/UnifiedAgentCardStatus";
import type { Membership } from "@/lib/agents-view/agents-grid";
import { useUiTranslation, type UiTranslator } from "@/lib/i18n/ui";
import type { AttentionState } from "@/lib/sidebar-attention";
import { cn } from "@/lib/utils";
import { useFeatureStatus } from "@/stores/session-status-selectors";

interface ComposerListRowProps {
  rowId: string;
  feature: Feature;
  projectName: string;
  state: AttentionState;
  /** Null when it isn't in the grid. */
  membership: Membership | null;
  /** The arrow keys are on it. */
  isCurrent: boolean;
  onToggle: (id: number) => void;
  onPoint: (id: number | null) => void;
  onDragStart: (event: ReactPointerEvent<HTMLElement>, id: number) => void;
}

/** One agent of the list; a click puts it in the grid or takes it off. */
export const ComposerListRow = memo(function ComposerListRow({
  rowId,
  feature,
  projectName,
  state,
  membership,
  isCurrent,
  onToggle,
  onPoint,
  onDragStart,
}: ComposerListRowProps): ReactElement {
  const { t } = useUiTranslation();
  const { id, title } = feature;
  const { kind } = useFeatureStatus(id);
  const isIn = membership !== null;
  const isChecked = isIn && membership !== "followed";
  return (
    <div
      id={rowId}
      role="row"
      aria-selected={isIn}
      title={[title, projectName, isIn && howItCame(membership, t)].filter(Boolean).join("\n")}
      onClick={() => onToggle(id)}
      onPointerEnter={() => onPoint(id)}
      onPointerLeave={() => onPoint(null)}
      onPointerDown={(event) => onDragStart(event, id)}
      onMouseDown={focusSearch}
      className={cn(
        "mx-1.5 flex h-8 cursor-pointer items-center rounded-md px-2 text-[13px] select-none hover:bg-accent/60",
        isCurrent && "bg-accent/60 ring-1 ring-primary ring-inset",
      )}
    >
      <div role="gridcell" className="flex min-w-0 flex-1 items-center gap-2">
        <span
          aria-hidden="true"
          className={cn(
            "flex size-4 shrink-0 items-center justify-center rounded border",
            isChecked
              ? "border-primary bg-primary text-primary-foreground"
              : membership === "followed"
                ? "border-primary text-primary"
                : "border-muted-foreground/50",
          )}
        >
          {isChecked && <CheckIcon className="size-3" />}
          {membership === "followed" && <RssIcon className="size-2.5" />}
        </span>
        <AgentCardStatusGlyph state={state} kind={kind} />
        <ProjectBadge projectId={feature.project_id} size="xs" />
        <span
          className={cn(
            "min-w-0 flex-1 truncate",
            isIn ? "font-medium text-foreground" : "text-muted-foreground",
          )}
        >
          {title}
        </span>
        <ActivityTime
          iso={feature.last_activity_at}
          className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums"
        />
      </div>
    </div>
  );
});

/** The user goes on typing after a click, wherever the focus was. */
function focusSearch(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
  const list = event.currentTarget.closest("[data-composer-list]");
  list?.querySelector("input")?.focus({ preventScroll: true });
}

function howItCame(membership: Membership, t: UiTranslator): string {
  switch (membership) {
    case "picked":
      return t("agents.view.compose.isPicked", "In the grid: you picked it");
    case "followed":
      return t("agents.view.compose.isFollowed", "In the grid: a followed group brought it");
    case "active":
      return t("agents.view.compose.isActive", "In the grid: it came by itself");
  }
}
