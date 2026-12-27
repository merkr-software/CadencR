import { useQuery } from "@tanstack/react-query";
import { useUiTranslation } from "@/lib/i18n/ui";
import { getMachineFeatureSettings } from "@/lib/mesh/machine-api";
import { getMachineClient } from "@/lib/mesh/machine-registry";
import { entryLineOf, PLACEMENT_SETTING_KEY, parsePlacementSummary } from "@/lib/mesh/placement";

/** A conversation's placement never changes once chosen. */
const SUMMARY_STALE_MS = Infinity;

/**
 * The machine tooltip of a conversation's header: where it runs and, when
 * Auto chose it, why (the `placement` setting kept there). `undefined` until
 * read, or when the conversation was started on a machine picked by hand.
 */
export function useMachinePlacementTitle(
  nodeId: string,
  featureId: number | undefined,
  machineName: string | undefined,
  reachable: boolean,
): string | undefined {
  const { t } = useUiTranslation();
  const query = useQuery({
    queryKey: ["machine-placement", nodeId, featureId],
    enabled: featureId !== undefined && reachable,
    staleTime: SUMMARY_STALE_MS,
    queryFn: async ({ signal }) => {
      const client = getMachineClient(nodeId);
      if (!client || featureId === undefined) throw new Error(`no client for ${nodeId}`);
      const settings = await getMachineFeatureSettings(client, featureId, signal);
      const stored = settings.find((entry) => entry.key === PLACEMENT_SETTING_KEY)?.value;
      const parsed = parsePlacementSummary(stored);
      // A summary that cannot be read is the error tooltip, not "picked by hand".
      if (parsed.error !== null) throw new Error(parsed.error);
      return parsed.value;
    },
  });
  if (query.isError) {
    return t("mesh.placement.headerUnread", "Couldn't read why this machine was chosen");
  }
  const summary = query.data;
  if (!summary) return undefined;
  const machine = machineName ?? summary.name;
  const why = entryLineOf(summary.reasons, t);
  if (!why)
    return t("mesh.placement.headerTitleBare", "Runs on {{machine}} · chosen by Auto", { machine });
  return t("mesh.placement.headerTitle", "Runs on {{machine}} · chosen by Auto: {{why}}", {
    machine,
    why,
  });
}
