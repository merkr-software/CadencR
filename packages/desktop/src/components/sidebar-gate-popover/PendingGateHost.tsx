import { translateUi } from "@/lib/i18n/ui";
import { useCallback, type ReactElement } from "react";
import { toast } from "@/lib/toast";
import { useSidebarAttention } from "@/components/SidebarAttentionProvider";
import { GatePopoverSheet } from "@/components/sidebar-gate-popover/GatePopoverSheet";
import { useCrossProjectNavigate } from "@/hooks/useCrossProjectNavigate";
import { attentionFeature } from "@/hooks/useGatePopoverContext";
import { useGateAdvance } from "@/hooks/useGateAdvance";
import { useGateQueueIds } from "@/hooks/useGateQueue";
import { useOpenGateQuickReply } from "@/hooks/useOpenGateQuickReply";
import { useGlobalShortcutById } from "@/hooks/useShortcut";
import { newestPendingRow } from "@/stores/pending-gate-popover-selectors";
import { useRemotePendingGates } from "@/stores/remote-pending-gates";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useSidebarOption } from "@/stores/sidebar-config-store";
import { trackFeature } from "@/lib/feature-usage";

/**
 * The parts of the quick reply that belong to no row: the phone's bottom sheet,
 * moving on after an answer, and the "Answer newest request" shortcut. Mounted
 * once, inside the sidebar (it reads the attention lists and navigates).
 */
export function PendingGateHost({
  activeFeatureId,
  onSelectFeature,
}: {
  activeFeatureId: number | null;
  onSelectFeature: (featureId: number) => void;
}): ReactElement {
  const { items, actions } = useSidebarAttention();
  const navigate = useCrossProjectNavigate(activeFeatureId, onSelectFeature);
  useGateAdvance();
  useAnswerNewestShortcut();
  const openConversation = useCallback(
    (featureId: number): void => {
      const feature = attentionFeature({ items, actions }, featureId);
      if (feature) navigate(feature);
      else
        toast.error(
          translateUi(
            "sidebar.pendingGateHost.couldNotOpenTheConversationIt",
            "Could not open the conversation: it is no longer in the sidebar",
          ),
          { scope: { featureId } },
        );
    },
    [actions, items, navigate],
  );
  return <GatePopoverSheet onOpenConversation={openConversation} />;
}

/**
 * "Answer newest request": opens the newest request's quick reply as the
 * user's own, so focus lands on its first action, whether the conversation
 * runs here or on another machine. Needs the quick reply on.
 */
function useAnswerNewestShortcut(): void {
  const mode = useSidebarOption("gatePopover");
  const queue = useGateQueueIds();
  const remote = useRemotePendingGates();
  const openQuickReply = useOpenGateQuickReply();
  useGlobalShortcutById("answer-newest-request", (event) => {
    event.preventDefault();
    trackFeature("sidebar_next_attention");
    if (mode === "off") {
      toast(
        translateUi(
          "sidebar.pendingGateHost.quickReplyIsOffChangeIt",
          "Quick reply is off: change it in the sidebar's display options",
        ),
      );
      return;
    }
    const queued = new Set(queue);
    const featureId = newestPendingRow(useSessionStatusStore.getState().bySession, remote, {
      accept: (id) => queued.has(id),
    });
    if (featureId == null) {
      toast(
        translateUi("sidebar.pendingGateHost.noRequestToAnswerHere", "No request to answer here"),
      );
      return;
    }
    openQuickReply(featureId);
  });
}
