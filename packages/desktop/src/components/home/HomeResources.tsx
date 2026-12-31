import type { ReactElement } from "react";
import { ResourceTable } from "@/components/ConversationResources";
import { Skeleton } from "@/components/ui/skeleton";
import { homePace, useFeatureResources } from "@/hooks/useFeatureResources";
import { apiErrorMessage, isUnanswered } from "@/lib/api-errors";
import { formatPercent } from "@/lib/format-number";
import { useUiTranslation } from "@/lib/i18n/ui";
import { formatMemory, sumUsage, type Usage } from "@/lib/process-usage";
import { cn } from "@/lib/utils";
import { useHomeDetail } from "@/stores/home-details-store";
import { HOME_INDENT_CLASS } from "./home-row";
import { HomeDisclosure } from "./HomeDisclosure";
import { HomeError, HomeSection, type HomeSectionProps } from "./HomeSection";
import { ResourceCurve } from "./ResourceCurve";
import { useResourceHistory } from "./useResourceHistory";

/** Side by side, or one over the other in a pane too narrow for two figures and their names. */
const CURVES_CLASS = cn(
  HOME_INDENT_CLASS,
  "grid grid-cols-1 gap-x-5 gap-y-2 @[17.5rem]:grid-cols-2",
);

const readCpu = (usage: Usage): number => usage.cpu_percent;
const readMemory = (usage: Usage): number => usage.memory_bytes;

/** The scales start no lower than these, so that a quiet agent reads as quiet. */
const CPU_FLOOR = 25;
const MEMORY_FLOOR = 256 * 1024 ** 2;

/**
 * What the conversation's processes use (the agent, what it started and its
 * terminals), live and over the last minutes; unfolded, each process by name.
 */
export function HomeResources({ conversation }: HomeSectionProps): ReactElement {
  const { t, i18n } = useUiTranslation();
  const { featureId, active, state } = conversation;
  const [open, toggle] = useHomeDetail(featureId, "processes");
  const query = useFeatureResources({ enabled: active, pace: open ? "live" : homePace(state) });
  const own = query.data?.find((entry) => entry.feature_id === featureId);
  const usage = own ? sumUsage(own.processes) : null;
  const samples = useResourceHistory(featureId, usage, query.dataUpdatedAt);
  // Unanswered: the last figures stay, and the sidebar's footer says why they do.
  if (query.isError && !isUnanswered(query.error)) {
    return (
      <HomeSection id="resources">
        <HomeError
          message={apiErrorMessage(
            query.error,
            t("sidebar.resources.loadError", "Failed to measure CPU and memory"),
          )}
          onRetry={() => void query.refetch()}
        />
      </HomeSection>
    );
  }
  return (
    <HomeSection id="resources">
      {own ? (
        <>
          <div className={cn(CURVES_CLASS, "pb-1")}>
            <ResourceCurve
              name={t("sidebar.resources.cpu", "CPU")}
              color="var(--acc-cyan)"
              samples={samples}
              floor={CPU_FLOOR}
              read={readCpu}
              format={(value) => formatPercent(value / 100, i18n.language)}
            />
            <ResourceCurve
              name={t("sidebar.resources.memory", "Memory")}
              color="var(--acc-purple)"
              samples={samples}
              floor={MEMORY_FLOOR}
              read={readMemory}
              format={(value) => formatMemory(value, t)}
            />
          </div>
          <HomeDisclosure
            open={open}
            onToggle={toggle}
            glyphless
            summary={
              <span className="text-xs text-muted-foreground">
                {t("workspace.home.resources.processes", "{{count, number}} processes", {
                  count: own.processes.length,
                  defaultValue_one: "{{count, number}} process",
                })}
              </span>
            }
          >
            <div className={cn(HOME_INDENT_CLASS, "pt-1 pb-2 text-xs")}>
              <ResourceTable own={own} all={query.data ?? [own]} />
            </div>
          </HomeDisclosure>
        </>
      ) : (
        <div
          role="status"
          aria-label={t("common.loading", "Loading…")}
          className={cn(CURVES_CLASS, "py-2")}
        >
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      )}
    </HomeSection>
  );
}
