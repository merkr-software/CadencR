import { useState, type Dispatch, type ReactElement, type SetStateAction } from "react";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useAutoNameFeature, useGetFeature } from "@/api/generated";
import { CustomActionsLauncher } from "./custom-actions/CustomActionsLauncher";
import { useWorkspaceHasGit } from "@/hooks/useProjectGit";
import { PhoneFeatureMoreSheet } from "./phone-header/PhoneFeatureMoreSheet";
import { GitActionButton } from "./git-actions/GitActionButton";
import { BranchChip } from "./branch-chip/BranchChip";
import { FeatureSettingsPopover } from "./FeatureSettingsPopover";
import { FeatureLabelChip } from "@/components/FeatureLabelChip";
import { useFeatureTitle } from "@/hooks/useFeatureTitle";
import { WorktreeSetupDetailsPanel } from "./WorktreeSetupSection";
import { useWorktreeSetup, type WorktreeSetupState } from "@/hooks/useWorktreeSetup";
import { WorktreeSetupHeader } from "./WorktreeSetupHeader";
import { ProjectBadge } from "@/components/ProjectBadge";
import { PhoneFeatureTitle } from "@/components/phone-header/PhoneFeatureTitle";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useSidebarCollapsed } from "@/components/SidebarContext";
import { SidebarCollapsedChrome } from "@/components/SidebarCollapsedChrome";
import { useFeatureSettingsShortcuts } from "./useFeatureSettingsShortcuts";
import { HAS_MAC_WINDOW_CONTROLS } from "@/lib/mac-window-controls";
import { autoNameErrorMessage } from "@/lib/auto-name-errors";
import { FeatureTitle, type FeatureTitleProps } from "./FeatureTitleMenu";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { lookupFeature } from "@/stores/session-status-handlers";

interface FeatureTopBarProps {
  featureId: number;
  projectId: number;
  mode?: "feature" | "session";
  className?: string;
  /** The session reporting the worktree's setup live. */
  sessionId?: string;
  onRetryWorktreeSetup?: () => void;
  /** Its first prompt was not sent: no project yet, so none of what works on one. */
  provisional?: boolean;
}

export function FeatureTopBar({
  featureId,
  projectId,
  mode = "feature",
  className,
  sessionId,
  onRetryWorktreeSetup,
  provisional = false,
}: FeatureTopBarProps): ReactElement {
  const { t } = useUiTranslation();
  const isSession = mode === "session";
  const { collapsed: sidebarCollapsed, setCollapsed: setSidebarCollapsed } = useSidebarCollapsed();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Loading or failed, the header never goes away: it would move the
  // conversation under it. The sidebar's list usually knows the title already.
  const { data, error } = useGetFeature(featureId);
  const feature = data ?? lookupFeature(featureId);
  // Live WS-pushed title from auto-naming (falls back to null).
  const { title: wsTitle, isAutoNaming } = useFeatureTitle(featureId);
  useFeatureSettingsShortcuts(isSession, setSettingsOpen);
  const hasGit = useWorkspaceHasGit() && !provisional;
  const worktreeSetup = useWorktreeSetup({
    featureId,
    projectId,
    sessionId,
    onRetrySetup: onRetryWorktreeSetup,
  });

  const autoNameMutation = useAutoNameFeature({
    mutation: {
      onError: (error) =>
        toast.error(autoNameErrorMessage(error), { scope: { projectId, featureId } }),
    },
  });

  // Auto-rename is allowed even when the title is still default ("Session N",
  // "Untitled Feature") — that's exactly the case where the implicit naming
  // silently failed and the user wants to retry from the title context menu.
  const handleAutoRename = (): void => {
    if (autoNameMutation.isPending) return;
    autoNameMutation.mutate({ id: featureId });
  };

  return (
    <FeatureHeaderChrome
      featureId={featureId}
      projectId={projectId}
      className={className}
      title={{
        featureId,
        title: wsTitle ?? feature?.title,
        loadError:
          error &&
          apiErrorMessage(
            error,
            t("sidebar.shortcuts.couldNotLoadThisConversation", "Could not load this conversation"),
          ),
        isAutoNaming: isAutoNaming || autoNameMutation.isPending,
        isAutoRenamePending: autoNameMutation.isPending,
        onAutoRename: handleAutoRename,
      }}
      featureLabel={feature?.label}
      isSession={isSession}
      sidebarCollapsed={sidebarCollapsed}
      onExpandSidebar={() => setSidebarCollapsed(false)}
      settingsOpen={settingsOpen}
      onSettingsOpenChange={setSettingsOpen}
      worktreeSetup={hasGit ? worktreeSetup : null}
      provisional={provisional}
    />
  );
}

interface FeatureHeaderChromeProps {
  featureId: number;
  projectId: number;
  className?: string;
  title: FeatureTitleProps;
  featureLabel?: string | null;
  isSession: boolean;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  settingsOpen: boolean;
  onSettingsOpenChange: Dispatch<SetStateAction<boolean>>;
  worktreeSetup: WorktreeSetupState | null;
  provisional: boolean;
}

/**
 * The feature header, one tree for both layouts: the phone's one 44px line
 * (menu, status dot, title, "…") or the desktop's row. Every control keeps its
 * place across a layout flip (an iPad rotating, a window crossing the phone
 * width), so the Git host keeps its open dialog and its runs.
 */
function FeatureHeaderChrome(props: FeatureHeaderChromeProps): ReactElement {
  const {
    featureId,
    projectId,
    className,
    featureLabel = null,
    isSession,
    sidebarCollapsed,
    onExpandSidebar,
    settingsOpen,
    onSettingsOpenChange,
    worktreeSetup,
    provisional,
  } = props;
  const phone = useIsMobile();
  const hasGit = useWorkspaceHasGit() && !provisional;
  return (
    <>
      <div
        data-feature-header
        data-phone-feature-header={phone || undefined}
        data-window-control-safe
        className={cn(
          "titlebar-drag",
          // A fixed height, the sidebar header's on desktop: what loads later
          // (title, worktree line) must not push the conversation down. It is
          // the same with the sidebar collapsed: the traffic lights move onto
          // this row (`SidebarCollapsedChrome`), the row never moves to them.
          phone
            ? "flex h-11 min-w-0 items-center gap-3 pr-1 pl-3"
            : "flex items-center gap-3 px-3 desktop:px-6",
          !phone && (HAS_MAC_WINDOW_CONTROLS ? "h-18" : "h-16"),
          className,
        )}
      >
        <SidebarCollapsedChrome
          visible={sidebarCollapsed}
          onExpand={onExpandSidebar}
          currentFeatureId={featureId}
        />
        {provisional ? (
          <NewConversationTitle title={props.title.title} />
        ) : phone ? (
          <PhoneFeatureTitle projectId={projectId} title={props.title} />
        ) : (
          <DesktopFeatureTitle {...props} />
        )}
        {/* Triggerless on phones: only its sheet, opened on an action's
            details from "…", the palette or a run's toast. */}
        {!provisional && <CustomActionsLauncher featureId={featureId} projectId={projectId} />}

        {hasGit ? (
          <GitActionButton
            featureId={featureId}
            projectId={projectId}
            phone={phone}
            // Only the phone sheet reads these; desktop gets nulls so a worktree
            // or label change doesn't re-render its Git control.
            worktree={phone ? (worktreeSetup?.header ?? null) : null}
            featureLabel={phone ? featureLabel : null}
            showCustomActions={phone}
          />
        ) : (
          phone &&
          !provisional && (
            <PhoneFeatureMoreSheet
              featureId={featureId}
              projectId={projectId}
              git={null}
              featureLabel={featureLabel}
              worktree={null}
              showCustomActions
            />
          )
        )}
        {hasGit && !phone && <BranchChip featureId={featureId} projectId={projectId} />}

        {!phone && !isSession && (
          <FeatureSettingsPopover
            featureId={featureId}
            open={settingsOpen}
            onOpenChange={onSettingsOpenChange}
          />
        )}
      </div>
      {worktreeSetup?.header.isOpen && <WorktreeSetupDetailsPanel {...worktreeSetup.details} />}
    </>
  );
}

/** Before the first prompt: no project badge and no menu, only what it will be. */
function NewConversationTitle({ title }: { title: string | undefined }): ReactElement {
  const { t } = useUiTranslation();
  return (
    <h1 className="min-w-0 flex-1 truncate text-lg font-semibold phone:text-base">
      {title || t("palette.steps.newConversation", "New conversation")}
    </h1>
  );
}

/** The desktop title block: badge, title and label, the worktree summary as a subtitle. */
function DesktopFeatureTitle({
  projectId,
  title,
  featureLabel,
  worktreeSetup,
}: FeatureHeaderChromeProps): ReactElement {
  return (
    // The worktree summary is a subtitle here, not a band below, so the
    // header height doesn't change (see DESIGN.md "Worktree row").
    <div className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
      <ProjectBadge projectId={projectId} size="md" className="justify-self-center" />
      <div className="flex min-w-0 items-center gap-3">
        <FeatureTitle {...title} />
        <FeatureLabelChip label={featureLabel} title={featureLabel ?? undefined} />
      </div>
      {worktreeSetup && (
        <WorktreeSetupHeader
          {...worktreeSetup.header}
          className="col-span-2 grid-cols-subgrid gap-x-3"
        />
      )}
    </div>
  );
}
