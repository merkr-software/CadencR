import { memo, type ReactElement } from "react";
import { AlertTriangleIcon, Loader2Icon, PlusIcon, SearchXIcon } from "lucide-react";
import { AgentIcon } from "@/components/AgentIcon";
import { EmptyState } from "@/components/EmptyState";
import { KbdShortcut } from "@/components/KbdShortcut";
import { Button } from "@/components/ui/button";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import type { AgentsScope } from "@/lib/agents-view/agents-filter";
import { useUiTranslation } from "@/lib/i18n/ui";
import { useAgentsViewStore } from "@/stores/agents-view-store";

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

export function AgentsLoading(): ReactElement {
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

export function AgentsLoadError({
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
export const AgentsNobody = memo(function AgentsNobody({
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

/** The filter leaves nobody. */
export const AgentsNoMatch = memo(function AgentsNoMatch({
  scope,
  hasChips,
}: {
  scope: AgentsScope;
  hasChips: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const title = hasChips
    ? t("agents.view.empty.noMatch", "No agent matches this filter")
    : scope === "forMe"
      ? t("agents.view.empty.nobodyWaits", "No agent is waiting for you")
      : t("agents.view.empty.nobodyWorks", "No agent is working right now");
  return (
    <AreaState
      icon={<SearchXIcon className="size-5" aria-hidden />}
      title={title}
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
          onClick={() => useAgentsViewStore.getState().setFilter({ scope: "active", chips: [] })}
        >
          {t("agents.view.empty.clear", "Back to the active agents")}
        </Button>
      }
    />
  );
});
