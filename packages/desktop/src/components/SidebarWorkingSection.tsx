import { useUiTranslation } from "@/lib/i18n/ui";
import { useMemo, type ReactElement } from "react";
import { LoaderIcon } from "lucide-react";
import { SidebarConversationBlock } from "@/components/SidebarConversationBlock";
import { useSidebarAttention } from "@/components/SidebarAttentionProvider";
import { nestedFeatureProjectId, useWorkspaceProjectRows } from "@/hooks/useWorkspaceProjectRows";
import { useSidebarOption } from "@/stores/sidebar-config-store";

interface SectionProps {
  activeFeatureId: number | null;
  onSelectFeature: (featureId: number) => void;
}

/**
 * "In progress" (F3): every agent at work in the workspace, longest
 * running first. A conversation leaves as soon as it asks something or
 * finishes: "For me" takes it from there. Off by default.
 */
export function SidebarWorkingSection(props: SectionProps): ReactElement | null {
  return useSidebarOption("workingBlock") ? <WorkingBlock {...props} /> : null;
}

function WorkingBlock({ activeFeatureId, onSelectFeature }: SectionProps): ReactElement | null {
  const { t } = useUiTranslation();
  const { items, loadingStates } = useSidebarAttention();
  const workspaceItems = useWorkspaceProjectRows(items, nestedFeatureProjectId);
  const features = useMemo(
    () => workspaceItems.filter((item) => item.state === "working").map((item) => item.feature),
    [workspaceItems],
  );
  return (
    <SidebarConversationBlock
      label={t("sidebar.workingSection.inProgress", "In progress")}
      icon={LoaderIcon}
      surface="working"
      features={features}
      count={features.length}
      loading={loadingStates.includes("working")}
      empty={t("sidebar.workingSection.noAgentAtWork", "No agent at work")}
      activeFeatureId={activeFeatureId}
      onSelectFeature={onSelectFeature}
    />
  );
}
