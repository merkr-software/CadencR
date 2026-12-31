import { memo, type ReactElement } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2Icon, PencilLineIcon, Trash2Icon } from "lucide-react";
import { useDeleteFeature, useListFeatureDrafts, type FeatureDraft } from "@/api/generated";
import { forgetDeletedFeature, leaveConversation } from "@/components/project-feature-navigation";
import { ProjectBadge } from "@/components/ProjectBadge";
import { SidebarBlock } from "@/components/SidebarBlock";
import { Button } from "@/components/ui/button";
import { useProjectName } from "@/hooks/useProjectColor";
import { useSidebarSectionFold } from "@/hooks/useSidebarSections";
import { apiErrorMessage, toastError } from "@/lib/api-errors";
import { navigateToConversation } from "@/lib/conversation-route";
import { useUiTranslation } from "@/lib/i18n/ui";
import { refreshDrafts } from "@/lib/provisional/queries";
import { cn } from "@/lib/utils";
import { useSidebarFilterQuery } from "@/stores/sidebar-filter-store";

/**
 * "Drafts": the conversations not started yet whose composer holds something,
 * across all projects, the newest first. Gone while there is none, and while
 * the sidebar filter shows its matches.
 */
export function SidebarDraftsSection({
  activeFeatureId,
}: {
  activeFeatureId: number | null;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const filtering = useSidebarFilterQuery() !== "";
  const { data: drafts, error } = useListFeatureDrafts();
  const fold = useSidebarSectionFold("drafts");
  const count = drafts?.length ?? 0;
  if (filtering || (count === 0 && !error)) return null;
  return (
    <SidebarBlock
      block="drafts"
      label={t("sidebar.drafts.title", "Drafts")}
      icon={PencilLineIcon}
      count={count}
      fold={fold}
      empty=""
      isEmpty={false}
      capped
    >
      {error && !drafts ? (
        <p role="alert" className="px-2 py-1 text-[11px] text-destructive">
          {apiErrorMessage(error, t("sidebar.drafts.loadFailed", "Could not load the drafts"))}
        </p>
      ) : (
        drafts?.map((draft) => (
          <DraftRow key={draft.id} draft={draft} isActive={draft.id === activeFeatureId} />
        ))
      )}
    </SidebarBlock>
  );
}

const DraftRow = memo(function DraftRow({
  draft,
  isActive,
}: {
  draft: FeatureDraft;
  isActive: boolean;
}): ReactElement {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const projectName = useProjectName(draft.project_id);
  const { remove, isRemoving } = useDeleteDraft(draft, isActive);
  const title = draft.preview || draft.title || t("sidebar.drafts.attachment", "Attachment");
  return (
    <div
      data-draft={draft.id}
      className={cn(
        "sidebar-row group/draft relative flex min-w-0 items-center rounded-md transition-colors hover:bg-sidebar-accent",
        isActive && "bg-sidebar-accent",
      )}
    >
      <button
        type="button"
        data-nav-item
        aria-current={isActive ? "page" : undefined}
        title={title}
        onClick={() =>
          navigateToConversation(navigate, draft.project_id, draft.id, { featureKnown: true })
        }
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md pr-8 pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring phone:min-h-11 phone:justify-center phone:pr-12"
      >
        <span className="w-full truncate">{title}</span>
        <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          <ProjectBadge projectId={draft.project_id} size="xs" />
          <span className="truncate">{projectName}</span>
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon"
        className={cn(
          "absolute top-1/2 right-1 size-6 -translate-y-1/2 text-muted-foreground hover:text-destructive phone:size-11",
          !isRemoving &&
            "can-hover:opacity-0 can-hover:group-focus-within/draft:opacity-100 can-hover:group-hover/draft:opacity-100",
        )}
        aria-label={t("sidebar.drafts.delete", "Delete the draft “{{title}}”", { title })}
        title={t("sidebar.drafts.deleteShort", "Delete the draft")}
        aria-busy={isRemoving}
        disabled={isRemoving}
        onClick={remove}
      >
        {isRemoving ? (
          <Loader2Icon className="size-3.5 animate-spin" />
        ) : (
          <Trash2Icon className="size-3.5" />
        )}
      </Button>
    </div>
  );
});

/** The service refuses once its first prompt was sent, from here or another device. */
function useDeleteDraft(
  draft: FeatureDraft,
  isActive: boolean,
): { remove: () => void; isRemoving: boolean } {
  const { t } = useUiTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useDeleteFeature({
    mutation: {
      onSuccess: () => {
        forgetDeletedFeature(queryClient, draft.id);
        if (isActive) leaveConversation(navigate, draft.project_id, null);
        return refreshDrafts(queryClient);
      },
      onError: (error) => {
        toastError(error, t("sidebar.drafts.deleteFailed", "Couldn't delete the draft"), {
          projectId: draft.project_id,
          featureId: draft.id,
        });
        void refreshDrafts(queryClient);
      },
    },
  });
  return {
    remove: () => mutate({ id: draft.id, params: { only_unused: true } }),
    isRemoving: isPending,
  };
}
