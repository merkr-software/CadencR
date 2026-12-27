import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  Loader2Icon,
  Maximize2Icon,
  Minimize2Icon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PinIcon,
  PinOffIcon,
  XIcon,
} from "lucide-react";
import { useGetFeatureSettings, type Feature, type Project } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { ProjectBadge } from "@/components/ProjectBadge";
import { KeyboardOnlyShortcutHint } from "@/components/KbdShortcut";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { AgentCardStatusGlyph, AgentCardStatusText } from "@/components/UnifiedAgentCardStatus";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";
import { currentWorktreeStatus } from "@/lib/launch/launch-plan";
import type { ShortcutId } from "@/lib/shortcuts/registry";
import { cn } from "@/lib/utils";
import { wsSessionIdFromFeature } from "@/lib/ws-session-id";
import { useFeatureStatus } from "@/stores/session-status-selectors";
import { liveWorktreeStatus } from "@/stores/ws-launch-state";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { isTurnInProgress } from "@/stores/ws-turn-lifecycle";
import type { WorktreeStatus } from "@/types/workflow";
import { AddToGridMenu } from "./AddToGridMenu";
import type { AgentsActions } from "./useAgentsActions";

/**
 * A pane's title: what the agent is doing, whose project it is, its name. It
 * takes the room the tabs and the actions leave, so a pane at rest gives the
 * whole line to it. The line is also the handle that moves the pane.
 */
export const AgentPaneTitle = memo(function AgentPaneTitle({
  feature,
  project,
  atRest = false,
}: {
  feature: Feature;
  project: Project;
  /** Its conversation is not loaded: nothing is requested for it. */
  atRest?: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const { state } = useFeatureAttention(feature.id);
  const { kind } = useFeatureStatus(feature.id);
  const label = feature.label?.trim();
  return (
    <div
      data-agent-pane-title
      className="flex min-w-0 flex-1 items-center gap-2 pl-2.5 select-none"
    >
      <AgentCardStatusGlyph state={state} kind={kind} />
      <ProjectBadge projectId={project.id} size="xs" />
      <h3
        title={[feature.title, project.name, label].filter(Boolean).join("\n")}
        className="min-w-0 flex-1 truncate text-[13px] leading-5 font-semibold text-foreground"
      >
        {feature.title}
      </h3>
      {feature.is_pinned && (
        // Tells why tidying up leaves it there.
        <PinIcon
          role="img"
          aria-label={t("agents.view.pane.pinned", "Pinned")}
          className="size-3 shrink-0 text-muted-foreground"
        />
      )}
      {!atRest && <WorktreeSetupMark featureId={feature.id} />}
      {label && (
        <span
          data-agent-pane-label
          className="max-w-28 shrink-0 truncate rounded-sm border border-border/80 px-1 py-0.5 text-[10.5px] leading-none font-medium text-foreground/80"
        >
          {label}
        </span>
      )}
      <span data-agent-pane-state className="flex shrink-0 items-center pr-2.5">
        <AgentCardStatusText state={state} kind={kind} lastActivityAt={feature.last_activity_at} />
      </span>
    </div>
  );
});

/** What the session reports, else what was saved: a failure is still told after a reload. */
function useWorktreeStatus(featureId: number): WorktreeStatus {
  const live = useWsSessionStore((state) => {
    const session = state.sessions[wsSessionIdFromFeature(featureId)];
    return session && liveWorktreeStatus(session, isTurnInProgress(session.lifecycle));
  });
  const { data } = useGetFeatureSettings(featureId);
  const settings = useMemo(() => settingsArrayToMap(data), [data]);
  return currentWorktreeStatus(live, settings);
}

/** The worktree only shows while it holds the agent back: being set up, or failed. */
function WorktreeSetupMark({ featureId }: { featureId: number }): ReactElement | null {
  const { t } = useUiTranslation();
  const status = useWorktreeStatus(featureId);
  const failed = status === "setup_error" || status === "create_error";
  if (!failed && status !== "creating" && status !== "setup_running") return null;
  const label = failed
    ? t("conversation.embeddedFeatureHeader.failedWorktree", "Git worktree setup failed")
    : t("conversation.embeddedFeatureHeader.preparingWorktree", "Preparing isolated Git worktree");
  const Icon = failed ? AlertTriangleIcon : Loader2Icon;
  return (
    <ShortcutTooltip label={label} className="shrink-0">
      <span
        role="img"
        aria-label={label}
        className={cn("inline-flex", failed ? "text-(--acc-red)" : "text-(--acc-yellow)")}
      >
        <Icon className={cn("size-3", !failed && "animate-spin")} />
      </span>
    </ShortcutTooltip>
  );
}

interface AgentPaneActionsProps {
  featureId: number;
  isPinned: boolean;
  isZoomed: boolean;
  /** Beside a lead pane, a pane is made the lead instead of enlarged. */
  canLead: boolean;
  actions: AgentsActions;
}

/** Shown on the active or hovered pane only (`agents-view.css`). */
export const AgentPaneActions = memo(function AgentPaneActions({
  featureId,
  isPinned,
  isZoomed,
  canLead,
  actions,
}: AgentPaneActionsProps): ReactElement {
  const { t } = useUiTranslation();
  const zoomLabel = isZoomed
    ? t("agents.view.pane.restore", "Back to all agents")
    : canLead
      ? t("agents.view.pane.lead", "Make it the large one")
      : t("agents.view.pane.enlarge", "Enlarge");
  const ZoomIcon = isZoomed ? Minimize2Icon : canLead ? PanelLeftIcon : Maximize2Icon;
  return (
    <div data-agent-pane-actions className="flex items-center">
      <PaneAction
        label={zoomLabel}
        shortcutId="agents-enlarge"
        onClick={() => actions.enlarge(featureId)}
      >
        <ZoomIcon className="size-3.5" />
      </PaneAction>
      <PaneMenu featureId={featureId} isPinned={isPinned} actions={actions} />
      <PaneAction
        label={t("agents.view.pane.remove", "Take off the screen")}
        shortcutId="agents-hide"
        onClick={() => actions.remove(featureId)}
      >
        <XIcon className="size-3.5" />
      </PaneAction>
    </div>
  );
});

const ACTION_CLASS =
  "size-6 shrink-0 rounded-md text-muted-foreground hover:bg-accent/70 hover:text-foreground";

function PaneAction({
  label,
  shortcutId,
  onClick,
  children,
}: {
  label: string;
  shortcutId: ShortcutId;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  const keys = useShortcutKeys(shortcutId);
  return (
    <ShortcutTooltip label={label} keys={keys} alignRight>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={ACTION_CLASS}
        aria-label={label}
        onClick={onClick}
      >
        {children}
      </Button>
    </ShortcutTooltip>
  );
}

function PaneMenu({
  featureId,
  isPinned,
  actions,
}: Omit<AgentPaneActionsProps, "isZoomed" | "canLead">): ReactElement {
  const { t } = useUiTranslation();
  const pinKeys = useShortcutKeys("agents-pin");
  const openKeys = useShortcutKeys("agents-open-feature");
  const label = t("agents.view.pane.more", "More actions");
  const PinActionIcon = isPinned ? PinOffIcon : PinIcon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(ACTION_CLASS, isPinned && "text-primary hover:text-primary")}
          aria-label={label}
          title={label}
        >
          <MoreHorizontalIcon className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => actions.open(featureId)}>
          <ArrowUpRightIcon />
          {t("agents.view.pane.open", "Open the conversation")}
          <KeyboardOnlyShortcutHint keys={openKeys} className="ml-auto pl-4" />
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.togglePin(featureId)}>
          <PinActionIcon />
          {isPinned
            ? t("agents.view.pane.unpin", "Unpin")
            : t("agents.view.pane.pin", "Pin: never tidied up")}
          <KeyboardOnlyShortcutHint keys={pinKeys} className="ml-auto pl-4" />
        </DropdownMenuItem>
        <AddToGridMenu featureId={featureId} actions={actions} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
