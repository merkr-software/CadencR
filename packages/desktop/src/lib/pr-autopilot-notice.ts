import { getGetFeatureQueryOptions } from "@/api/generated";
import { translateUi } from "@/lib/i18n/ui";
import { isWatchingFeature, notifyAgentDone } from "@/lib/notify-agent-done";
import { queryClient } from "@/lib/queryClient";
import { toast } from "@/lib/toast";
import { optionalNumber } from "@/stores/ws-envelope-payload-primitives";

/**
 * What the agent looking after a pull request has to tell, once per event: it
 * is ready to merge, or given back. Like the end of a turn, except for the user
 * who watches the conversation: nothing in it says so, a toast does.
 */
export async function announcePrAutopilot(payload: Record<string, unknown>): Promise<void> {
  const featureId = optionalNumber(payload, "feature_id");
  const number = optionalNumber(payload, "pr_number");
  const { notice } = payload;
  if (featureId === undefined || number === undefined) return;
  if (notice !== "ready" && notice !== "handed_over") return;
  const ready = notice === "ready";
  const body = ready
    ? translateUi("prAutopilot.notice.ready", "#{{number}} is ready to merge", { number })
    : translateUi("prAutopilot.notice.handedOver", "Over to you: CI is still red on #{{number}}", {
        number,
      });
  const show = ready ? toast.success : toast.warning;
  if (isWatchingFeature(featureId)) {
    show(body);
    return;
  }
  try {
    // The conversation can be in a project list nobody has opened yet.
    const feature = await queryClient.fetchQuery(getGetFeatureQueryOptions(featureId));
    notifyAgentDone({
      status: ready ? "completed" : "needs_input",
      featureTitle: feature.title,
      featureId,
      projectId: feature.project_id,
      routeType: "session",
      body,
    });
  } catch {
    // Without its conversation there is nothing to open: the news still shows.
    show(body);
  }
}
