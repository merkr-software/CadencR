import { useState, type KeyboardEvent, type ReactElement } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { UsageSegmentedControl } from "@/components/usage/UsageSegmentedControl";
import { useFeatureResources } from "@/hooks/useFeatureResources";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { filterChange, ProcessBrowser, type ProcessBrowserState } from "./processes/ProcessBrowser";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsPageSection } from "./SettingsPageSection";
import { ErrorRow } from "./SettingsStateRows";

const LOADING_ROWS = 6;

/** Settings → Processes: what every conversation runs now, and what it adds up to. */
export function ProcessesSection(): ReactElement {
  const { t } = useUiTranslation();
  // Kept here: the table is gone while a measure fails, and comes back with the next one.
  const [table, setTable] = useState<ProcessBrowserState>({
    view: "conversation",
    sort: "cpu",
    query: "",
    collapsed: new Set(),
    collapsedMatches: new Set(),
  });
  const changeTable = (change: Partial<ProcessBrowserState>): void =>
    setTable((current) => ({ ...current, ...change }));
  // Escape leaves Settings: from any control of the page, it first clears the filter.
  const clearOnEscape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !table.query || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    changeTable(filterChange(""));
  };
  const { data, isError, error } = useFeatureResources();
  const empty = data?.every((conversation) => conversation.processes.length === 0) ?? false;
  return (
    <SettingsPageSection pageId="processes">
      <div role="presentation" onKeyDown={clearOnEscape}>
        <SettingsGroup
          title={t("system.processes.runningNow", "Running now")}
          bare={isError}
          action={
            isError || empty ? null : (
              <UsageSegmentedControl
                value={table.view}
                options={[
                  {
                    value: "conversation",
                    label: t("system.processes.byConversation", "By conversation"),
                  },
                  {
                    value: "flat",
                    label: t("sidebar.display.lens.option.flat.label", "Flat list"),
                  },
                ]}
                onChange={(view) => changeTable({ view })}
                ariaLabel={t("sidebar.display.lens.label", "Group by")}
                className="phone:[&>button]:hit-area"
              />
            )
          }
        >
          {isError ? (
            <ErrorRow
              label={apiErrorMessage(
                error,
                t("sidebar.resources.loadError", "Failed to measure CPU and memory"),
              )}
            />
          ) : !data ? (
            <LoadingRows />
          ) : empty ? (
            <p className="px-5 py-6 text-center text-xs text-muted-foreground">
              {t(
                "system.processes.empty",
                "Nothing is running. Agents, their commands and your terminals show up here while they run.",
              )}
            </p>
          ) : (
            <ProcessBrowser conversations={data} state={table} onChange={changeTable} />
          )}
        </SettingsGroup>
      </div>
    </SettingsPageSection>
  );
}

function LoadingRows(): ReactElement {
  const { t } = useUiTranslation();
  return (
    <div
      role="status"
      aria-label={t("sidebar.resources.loading", "Measuring CPU and memory")}
      className="space-y-4 px-5 py-4"
    >
      {Array.from({ length: LOADING_ROWS }, (_, index) => (
        <Skeleton key={index} className="h-3.5 bg-foreground/10" />
      ))}
    </div>
  );
}
