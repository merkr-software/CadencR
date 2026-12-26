import { useMemo, type ReactElement } from "react";
import { useGetFeatureSettings } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { BashBlock } from "@/components/BashBlock";
import { useWorkspaceSessionSelector } from "@/hooks/useWorkspaceSession";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { SessionEntry } from "@/stores/ws-session-types";
import { OUTPUT_INTERVAL_MS, useThrottledValue } from "./useThrottledValue";

const selectSetupOutput = (entry: SessionEntry | undefined) => ({
  output: entry?.worktreeSetupOutput,
});

/** The setup's whole output: live lines, else the log saved with it. */
export function LaunchOutput({
  sessionId,
  featureId,
}: {
  sessionId: string | undefined;
  featureId: number;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { output } = useWorkspaceSessionSelector(sessionId ?? "", selectSetupOutput);
  const { data } = useGetFeatureSettings(featureId);
  // Each pass reads the whole log again: not once per line.
  const shown = useThrottledValue(output, OUTPUT_INTERVAL_MS);
  const live = useMemo(() => shown?.join("\n"), [shown]);
  const log = live || settingsArrayToMap(data).worktree_setup_log;
  if (!log) return null;
  return (
    <div className="pt-2">
      <BashBlock
        command={t("conversation.launch.setupOutput", "Setup output")}
        content={log}
        bodyExtraClassName="max-h-60 overflow-y-auto"
      />
    </div>
  );
}
