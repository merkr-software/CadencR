import { useCallback, type ReactElement, type ReactNode } from "react";
import { GlobeIcon, ReplyIcon, SquareTerminalIcon } from "lucide-react";
import { useListFeatureActivity, useListFeatures, type Feature } from "@/api/generated";
import { ActivityTime } from "@/components/ActivityTime";
import {
  attentionBandClass,
  AttentionMark,
  attentionToneClass,
  useAttentionPendingKind,
} from "@/components/row-details/AttentionMark";
import { RowDetailsRequest } from "@/components/row-details/RowDetailsRequest";
import { Button } from "@/components/ui/button";
import { getModelLabel } from "@/hooks/modelSelectorShared";
import { useNow } from "@/hooks/useNow";
import { useSidebarLiveSources } from "@/hooks/useSidebarLiveSources";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import { formatElapsed } from "@/lib/format-elapsed";
import { useUiTranslation } from "@/lib/i18n/ui";
import { ProviderIcon, useProviderMetadata } from "@/lib/provider-icons";
import { serverToLocalMs } from "@/lib/server-clock";
import { ATTENTION_LABEL } from "@/lib/sidebar-attention";
import { lastActivityOf } from "@/lib/sidebar-lens";
import { featureActivityParams, sidebarPollInterval } from "@/lib/sidebar-queries";
import { elapsedTurnClock, turnClockFromStatus, type TurnClock } from "@/lib/turn-clock";
import { cn } from "@/lib/utils";
import { useBrowserStore } from "@/stores/browser-store";
import { parseThinkingEffort, thinkingEffortLabel } from "@/shared/thinking-effort";
import { useSessionStatus } from "@/stores/session-status-selectors";
import type { SessionEntry } from "@/stores/ws-session-types";
import type { HomeConversation } from "./home-conversation";
import { HomeContextGauge } from "./HomeContextGauge";
import { HomeGoal } from "./HomeGoal";
import type { HomeSectionProps } from "./HomeSection";

function statusSlice(entry: SessionEntry | undefined) {
  return {
    sessionDbId: entry?.sessionDbId ?? null,
    selection: entry?.currentSelection ?? null,
    effort: entry?.currentThinkingEffort ?? null,
    usage: entry?.contextUsage ?? null,
  };
}

/**
 * What to take in first, across the whole tab: what the agent is doing and
 * since when, on which model, then what it waits for, on a band in the state's
 * color. Its vital signs and its goal come right under.
 */
export function HomeStatus({
  conversation,
  navigation,
  actions,
}: HomeSectionProps & {
  /** The tab's own buttons, at the end of the first line. */
  actions?: ReactNode;
}): ReactElement {
  // `ATTENTION_LABEL` reads translated getters: re-render on a language change.
  const { t } = useUiTranslation();
  const { featureId, sessionKey, state, active } = conversation;
  const pendingKind = useAttentionPendingKind({ state, sourceFeatureId: featureId });
  const { sessionDbId, selection, effort, usage } = useWorkspaceSessionSelector(
    sessionKey,
    statusSlice,
  );
  const clock = turnClockFromStatus(useSessionStatus(sessionDbId));
  const lastActivity = useLastActivity(conversation);
  const working = state === "working";
  return (
    <section
      data-home-section="status"
      data-home-state={state}
      aria-label={t("workspace.home.section.status", "Status")}
    >
      <div
        className={cn(
          "relative isolate px-5 py-4 phone:px-4",
          attentionToneClass(state, pendingKind),
        )}
      >
        {/* Rises from the pane's own ground, which a segmented tab above continues. */}
        <div
          aria-hidden
          className={cn(
            "absolute inset-0 -z-10 transition-colors duration-200 [mask-image:linear-gradient(to_bottom,transparent,black_4rem)]",
            attentionBandClass(state, pendingKind),
            state === "idle" && "bg-foreground/[0.03]",
          )}
        />
        <header className="flex items-start gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <AttentionMark state={state} pendingKind={pendingKind} />
            <div className="min-w-0 flex-1">
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                <span className="text-[19px] leading-6 font-semibold tracking-[-0.01em] text-foreground">
                  {ATTENTION_LABEL[state]}
                </span>
                {clock ? (
                  <TurnTimer clock={clock} />
                ) : (
                  <ActivityTime
                    iso={lastActivity}
                    mode="ago"
                    className="text-[12.5px] text-muted-foreground tabular-nums"
                  />
                )}
              </p>
              {selection && (
                <AgentLine
                  selection={selection}
                  effort={effort}
                  providers={conversation.providers}
                />
              )}
            </div>
          </div>
          {actions}
        </header>
        {state === "waiting" && (
          <div className="mt-1 pl-12 [&_[data-row-details-request]]:-mx-3.5 [&_[data-row-details-request]]:border-b-0">
            <RowDetailsRequest featureId={featureId} />
            <Button
              type="button"
              size="xs"
              className="first:mt-2 phone:h-11"
              onClick={navigation.showAgent}
            >
              <ReplyIcon />
              {t("workspace.home.status.answer", "Answer in the conversation")}
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2 border-t border-border/60 px-5 py-3.5 empty:hidden phone:px-4">
        <HomeContextGauge usage={usage} working={working} />
        <OpenThings conversation={conversation} navigation={navigation} />
      </div>
      <HomeGoal featureId={featureId} sessionDbId={sessionDbId} working={working} active={active} />
    </section>
  );
}

/** When the conversation last moved, as its sidebar row says it: only the lists know. */
function useLastActivity({ featureId, projectId, active }: HomeConversation): string | undefined {
  const select = useCallback(
    (features: Feature[]) => {
      const feature = features.find(({ id }) => id === featureId);
      return feature && lastActivityOf(feature);
    },
    [featureId],
  );
  return useListFeatures(
    { project_id: projectId, include_archived: false },
    { query: { enabled: active, select } },
  ).data;
}

/** Provider, model and effort, in the composer's words; an effort left to the model goes unsaid. */
function AgentLine({
  selection,
  effort,
  providers,
}: {
  selection: NonNullable<SessionEntry["currentSelection"]>;
  effort: string | null;
  providers: HomeConversation["providers"];
}): ReactElement {
  const { providerId, modelId } = selection;
  const provider = useProviderMetadata(providerId);
  const level = parseThinkingEffort(effort ?? undefined);
  const setup = [
    provider?.label ?? providerId,
    getModelLabel(providers, providerId, modelId),
    ...(level ? [thinkingEffortLabel(level)] : []),
  ];
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-[12.5px] leading-5 text-muted-foreground">
      <ProviderIcon providerId={providerId} alt="" className="size-4 rounded-sm" />
      <span className="min-w-0 truncate">{setup.join(" · ")}</span>
    </p>
  );
}

/** How long the turn has run; while it waits on the user, how long it has waited. */
function TurnTimer({ clock }: { clock: TurnClock }): ReactElement {
  const { t } = useUiTranslation();
  const now = useNow(true, 1_000, serverToLocalMs(clock.startedAtMs));
  const { totalMs } = elapsedTurnClock(clock, now);
  const waitedMs =
    clock.waitingSinceMs == null ? null : now - serverToLocalMs(clock.waitingSinceMs);
  return (
    <span
      className="font-mono text-[13.5px] font-medium text-(--tone) tabular-nums"
      title={
        waitedMs === null
          ? t("workspace.home.status.turnElapsed", "Time since this turn started")
          : t("workspace.home.status.waitingFor", "Time it has been waiting for you")
      }
    >
      {formatElapsed(waitedMs ?? totalMs)}
    </span>
  );
}

/** The terminals and browser tabs the conversation keeps open, each leading to its tab. */
function OpenThings({
  conversation: { featureId, projectId, active },
  navigation,
}: HomeSectionProps): ReactElement | null {
  const { t } = useUiTranslation();
  const live = useSidebarLiveSources();
  const shells =
    useListFeatureActivity(featureActivityParams(projectId), {
      query: {
        enabled: active,
        refetchInterval: (query) => sidebarPollInterval(live, (query.state.data?.length ?? 0) > 0),
      },
    }).data?.find((entry) => entry.feature_id === featureId)?.shell_count ?? 0;
  const pages = useBrowserStore((store) => store.countsByScope[featureId] ?? 0);
  if (shells === 0 && pages === 0) return null;
  return (
    <p className="-mx-1.5 flex flex-wrap items-center gap-x-1.5">
      {shells > 0 && (
        <OpenThing
          icon={<SquareTerminalIcon className="text-[var(--acc-orange)]" />}
          onOpen={() => navigation.openTab("terminal")}
        >
          {t("sidebar.row.shellCommand", "{{count}} shell commands running", {
            count: shells,
            defaultValue_one: "{{count}} shell command running",
          })}
        </OpenThing>
      )}
      {pages > 0 && (
        <OpenThing
          icon={<GlobeIcon className="text-[var(--acc-cyan)]" />}
          onOpen={() => navigation.openTab("browser")}
        >
          {t("sidebar.row.browserTab", "{{count}} browser tabs open", {
            count: pages,
            defaultValue_one: "{{count}} browser tab open",
          })}
        </OpenThing>
      )}
    </p>
  );
}

function OpenThing({
  icon,
  onOpen,
  children,
}: {
  icon: ReactNode;
  onOpen: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-[12.5px] text-foreground outline-none transition-colors duration-150 hover:bg-foreground/[0.06] focus-visible:ring-1 focus-visible:ring-ring phone:min-h-11 [&_svg]:size-4 [&_svg]:shrink-0"
    >
      {icon}
      <span className="truncate">{children}</span>
    </button>
  );
}
