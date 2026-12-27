import { memo, type ReactElement } from "react";
import {
  AlertTriangleIcon,
  LayoutDashboardIcon,
  Loader2Icon,
  PlusIcon,
  SearchXIcon,
} from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { EmptyState } from "@/components/EmptyState";
import { KbdShortcut } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { ACTIVE_GRID_ID } from "@/lib/agents-view/agents-grid";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import type { AgentsData } from "./useAgentsData";
import type { AgentsFilterSets } from "./useAgentsFilterSets";
import type { AgentsScreen } from "./useAgentsScreen";

/** The shared empty state, filling the area and announced politely (an error assertively). */
function AreaState({
  role = "status",
  ...props
}: Parameters<typeof EmptyState>[0] & { role?: "status" | "alert" }): ReactElement {
  return (
    <div role={role} className="min-h-0 flex-1">
      <EmptyState {...props} />
    </div>
  );
}

function AgentsLoading(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      role="status"
      aria-label={t("agents.view.loading", "Loading the agents")}
      className="flex flex-1 items-center justify-center"
    >
      <Loader2Icon className="size-6 animate-spin text-muted-foreground" />
    </div>
  );
}

function AgentsLoadError({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  return (
    <AreaState
      role="alert"
      icon={<AlertTriangleIcon className="size-5 text-(--acc-red)" aria-hidden />}
      title={t("agents.view.error.title", "Could not load the agents")}
      description={message}
      action={
        <Button type="button" size="sm" variant="secondary" onClick={onRetry}>
          {t("agents.view.error.retry", "Try again")}
        </Button>
      }
    />
  );
}

/** Nobody to show without a filter: say who comes by themselves, and how to bring one. */
const AgentsNobody = memo(function AgentsNobody({
  hasAgents,
  onAdd,
}: {
  hasAgents: boolean;
  onAdd: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-add");
  return (
    <AreaState
      icon={<AgentIcon className="size-5" aria-hidden />}
      title={
        hasAgents
          ? t("agents.view.empty.quietTitle", "No agent is working")
          : t("agents.view.empty.noneTitle", "No agents yet")
      }
      description={t(
        "agents.view.empty.description",
        "An agent comes here by itself when it works or waits for you.",
      )}
      action={
        <Button type="button" size="sm" variant="secondary" onClick={onAdd} className="gap-1.5">
          <PlusIcon className="size-3.5" />
          {t("agents.view.empty.add", "Add an agent")}
          <KbdShortcut keys={keys} variant="hint" />
        </Button>
      }
    />
  );
});

/** A grid of the user's with nobody in it for now. */
const EmptyGrid = memo(function EmptyGrid({
  isFollowing,
  onCompose,
}: {
  isFollowing: boolean;
  onCompose: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agents-compose");
  return (
    <AreaState
      icon={<LayoutDashboardIcon className="size-5" aria-hidden />}
      title={t("agents.view.empty.gridTitle", "This grid is empty")}
      description={
        isFollowing
          ? t(
              "agents.view.empty.gridFollows",
              "The agents it follows come here when they work or wait for you.",
            )
          : t("agents.view.empty.gridHint", "Choose the agents you want to see here.")
      }
      action={
        <Button type="button" size="sm" variant="secondary" onClick={onCompose} className="gap-1.5">
          {t("agents.view.compose.action", "Compose")}
          <KbdShortcut keys={keys} variant="hint" />
        </Button>
      }
    />
  );
});

/** The filter leaves nobody. */
const AgentsNoMatch = memo(function AgentsNoMatch(): ReactElement {
  const { t } = useUiTranslation();
  const hasChips = useAgentsViewStore((state) => state.chips.length > 0);
  return (
    <AreaState
      icon={<SearchXIcon className="size-5" aria-hidden />}
      title={
        hasChips
          ? t("agents.view.empty.noMatch", "No agent matches this filter")
          : t("agents.view.empty.nobodyWaits", "No agent is waiting for you")
      }
      description={
        hasChips
          ? t("agents.view.empty.noMatchHint", "Remove a filter to see more of them.")
          : t("agents.view.empty.scopeHint", "They show up here as soon as one does.")
      }
      action={
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => useAgentsViewStore.getState().setFilter({ onlyForMe: false, chips: [] })}
        >
          {t("agents.view.empty.showGrid", "Show the whole grid")}
        </Button>
      }
    />
  );
});

/** What the area says when no pane can be laid out. */
export function NoStrip({
  data,
  screen,
  filter,
  onAdd,
  onCompose,
}: {
  data: AgentsData;
  screen: AgentsScreen;
  filter: AgentsFilterSets;
  onAdd: () => void;
  onCompose: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { grid, shown, isFiltered } = screen;
  const { error, retry } = data.error ? data : filter;
  // With panes to show, only the measure of the area is missing.
  if (error && shown.length === 0) {
    return (
      <AgentsLoadError
        message={apiErrorMessage(error, t("agents.view.error.unknown", "Unknown error"))}
        onRetry={retry}
      />
    );
  }
  if (!data.isReady || filter.isSearching || shown.length > 0) return <AgentsLoading />;
  if (isFiltered) return <AgentsNoMatch />;
  if (grid.id !== ACTIVE_GRID_ID) {
    return <EmptyGrid isFollowing={grid.follows.length > 0} onCompose={onCompose} />;
  }
  return <AgentsNobody hasAgents={data.ids.length > 0} onAdd={onAdd} />;
}
