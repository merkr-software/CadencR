import {
  memo,
  useCallback,
  useMemo,
  type ComponentType,
  type ReactElement,
  type ReactNode,
  type RefCallback,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetWorkspaceSettingQueryKey } from "@/api/generated";
import { Skeleton } from "@/components/ui/skeleton";
import { useSettledWorkspaceActive } from "@/components/workspace-pool/workspace-activity";
import { useFeatureAttention } from "@/hooks/useFeatureAttention";
import { useHomeSections } from "@/hooks/useHomeSections";
import { apiErrorMessage } from "@/lib/api-errors";
import {
  HOME_HIDDEN_SETTING,
  HOME_ORDER_SETTING,
  homeColumns,
  type HomeSectionId,
} from "@/lib/home/home-sections";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import type { HomeConversation } from "./home-conversation";
import { HOME_DIVIDER_CLASS } from "./home-row";
import { HOME_SECTION_META } from "./home-section-meta";
import { HomeAgents } from "./HomeAgents";
import { HomeBranches } from "./HomeBranches";
import {
  HideSectionProvider,
  HOME_BLOCK_CLASS,
  HomeError,
  type HomeSectionProps,
} from "./HomeSection";
import { HomeChanges } from "./HomeChanges";
import { HomeCustomize } from "./HomeCustomize";
import { HomeMessages } from "./HomeMessages";
import { HomeObjects } from "./HomeObjects";
import { HomePlugins } from "./HomePlugins";
import { HomePorts } from "./HomePorts";
import { HomePullRequests } from "./HomePullRequests";
import { HomeResources } from "./HomeResources";
import { HomeScheduleEditor } from "./HomeScheduleEditor";
import { HomeSchedules } from "./HomeSchedules";
import { HomeStatus } from "./HomeStatus";
import { HomeTasks } from "./HomeTasks";
import { useBoardSize } from "./useBoardSize";
import { useHomeNavigation } from "./useHomeNavigation";
import { useHomePresence } from "./useHomePresence";

/** Memoized: the board renders with every Git status, port scan and answer it waits for. */
const Status = memo(HomeStatus);
const SECTIONS: Record<ColumnId, ComponentType<HomeSectionProps>> = {
  changes: memo(HomeChanges),
  "pull-requests": memo(HomePullRequests),
  tasks: memo(HomeTasks),
  agents: memo(HomeAgents),
  objects: memo(HomeObjects),
  branches: memo(HomeBranches),
  resources: memo(HomeResources),
  ports: memo(HomePorts),
  plugins: memo(HomePlugins),
  schedules: memo(HomeSchedules),
  messages: memo(HomeMessages),
};

export interface HomeTabProps extends Omit<HomeConversation, "state" | "active"> {
  /** Sends the conversation's agent a message. */
  onAskAgent: (message: string) => void;
}

/**
 * The conversation at a glance: what its agent does, what happened to the code,
 * what it left running and drawn. Each section leads to the tab that has the
 * whole story, and the user chooses which ones show, and in which order.
 */
export const HomeTab = memo(function HomeTab(props: HomeTabProps): ReactElement {
  const { featureId, layoutFeatureId, projectId, sessionKey, hasGit, providers, onAskAgent } =
    props;
  const { state } = useFeatureAttention(featureId);
  const workspaceActive = useSettledWorkspaceActive();
  const [{ visible, columns }, measure] = useBoardSize();
  const active = workspaceActive && visible;
  const conversation = useMemo<HomeConversation>(
    () => ({ featureId, layoutFeatureId, projectId, sessionKey, hasGit, providers, state, active }),
    [featureId, layoutFeatureId, projectId, sessionKey, hasGit, providers, state, active],
  );
  return (
    <HomeBoard
      conversation={conversation}
      columns={columns}
      measure={measure}
      onAskAgent={onAskAgent}
    />
  );
});

function HomeBoard({
  conversation,
  columns,
  measure,
  onAskAgent,
}: {
  conversation: HomeConversation;
  columns: number;
  measure: RefCallback<HTMLElement>;
} & Pick<HomeTabProps, "onAskAgent">): ReactElement {
  const { t } = useUiTranslation();
  const sections = useHomeSections();
  const { order, hidden, isReady, error, setShown } = sections;
  const { featureId, layoutFeatureId } = conversation;
  const navigation = useHomeNavigation({ featureId, layoutFeatureId, onAskAgent });
  const shown = useMemo(
    () => new Set(isReady ? order.filter((id) => !hidden.has(id)) : []),
    [hidden, isReady, order],
  );
  const presence = useHomePresence(conversation, shown);
  const hide = useCallback((id: HomeSectionId) => setShown(id, false), [setShown]);
  const filled = [...shown].filter((id) => id !== "status" && presence[id] === true);
  const quiet = [...shown].filter((id) => presence[id] === false);
  const customize = useMemo(() => <HomeCustomize sections={sections} />, [sections]);
  return (
    <HideSectionProvider value={hide}>
      <HomeScheduleEditor conversation={conversation}>
        <div
          ref={measure}
          data-home
          aria-busy={(!isReady && error === null) || undefined}
          className={cn("h-full overflow-y-auto overscroll-y-contain", HOME_DIVIDER_CLASS)}
        >
          {error !== null ? (
            <UnreadChoice error={error} />
          ) : !isReady ? (
            <LoadingBoard />
          ) : (
            <>
              {shown.has("status") ? (
                <Status conversation={conversation} navigation={navigation} actions={customize} />
              ) : (
                <div className="flex justify-end px-3 py-1.5">{customize}</div>
              )}
              <Columns count={columns} ids={filled}>
                {(id) => {
                  const Section = SECTIONS[id];
                  return <Section key={id} conversation={conversation} navigation={navigation} />;
                }}
              </Columns>
              {quiet.length > 0 && (
                <p
                  data-home-quiet
                  className="px-5 py-3.5 text-[11.5px] leading-5 text-pretty text-muted-foreground phone:px-4"
                >
                  {t("workspace.home.nothingYet", "Nothing to show yet: {{sections}}.", {
                    sections: quiet.map((id) => HOME_SECTION_META[id].label).join(", "),
                  })}
                </p>
              )}
            </>
          )}
        </div>
      </HomeScheduleEditor>
    </HideSectionProvider>
  );
}

/** The user's sections are unknown: nothing shows in their place, that a change would then save. */
function UnreadChoice({ error }: { error: unknown }): ReactElement {
  const { t } = useUiTranslation();
  const queryClient = useQueryClient();
  const retry = (): void => {
    for (const key of [HOME_ORDER_SETTING, HOME_HIDDEN_SETTING]) {
      void queryClient.refetchQueries({ queryKey: getGetWorkspaceSettingQueryKey(key) });
    }
  };
  return (
    <div className={HOME_BLOCK_CLASS}>
      <HomeError
        message={t(
          "workspace.home.settingsFailed",
          "Your choice of sections could not be read: {{error}}",
          { error: apiErrorMessage(error, t("common.unknownError", "Unknown error")) },
        )}
        onRetry={retry}
      />
    </div>
  );
}

type ColumnId = Exclude<HomeSectionId, "status">;

function isInColumn(id: HomeSectionId): id is ColumnId {
  return id !== "status";
}

function Columns({
  ids,
  count,
  children,
}: {
  ids: readonly HomeSectionId[];
  count: number;
  children: (id: ColumnId) => ReactNode;
}): ReactElement | null {
  if (ids.length === 0) return null;
  return (
    <div className="flex divide-x divide-border/60">
      {homeColumns(ids, count).map((column, index) => (
        <div key={index} className={cn("min-w-0 flex-1", HOME_DIVIDER_CLASS)}>
          {column.filter(isInColumn).map(children)}
        </div>
      ))}
    </div>
  );
}

function LoadingBoard(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      role="status"
      aria-label={t("common.loading", "Loading…")}
      className={cn("pointer-events-none", HOME_DIVIDER_CLASS)}
    >
      <div className="flex items-center gap-3 px-5 py-4 phone:px-4">
        <Skeleton className="size-9" />
        <Skeleton className="h-5 w-40" />
      </div>
      {["w-3/5", "w-2/5", "w-1/2"].map((width) => (
        <div key={width} className="flex flex-col gap-3 px-5 py-4 phone:px-4">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className={cn("h-3", width)} />
        </div>
      ))}
    </div>
  );
}
