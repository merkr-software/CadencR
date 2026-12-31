import { memo, useCallback, useRef, type ReactElement } from "react";
import { CheckIcon, ChevronDownIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { useListProjects, type Project } from "@/api/generated";
import {
  WORKTREE_MANIFEST_SEGMENT,
  WORKTREE_SEGMENT_TOOLTIP,
} from "@/components/agent-session/meta-bar-chip-styles";
import { useBranchPickerOpen } from "@/components/agent-session/useBranchPickerOpen";
import {
  BRANCH_PICKER_CLASS,
  BranchSearchField,
  branchRowClass,
} from "@/components/branch-chip/BranchPickerParts";
import {
  AdaptivePopover,
  AdaptivePopoverContent,
  AdaptivePopoverTrigger,
} from "@/components/PhoneSheetMenu";
import { useComposerEditorFocus } from "@/components/composer/ComposerContext";
import { ProjectBadge } from "@/components/ProjectBadge";
import { ShortcutTooltip } from "@/components/ShortcutTooltip";
import { useAddProject } from "@/hooks/useAddProject";
import {
  useFilteredVirtualList,
  type FilteredVirtualListRowContext,
} from "@/hooks/useFilteredVirtualList";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { ProvisionalConversation } from "@/hooks/useProvisionalConversation";
import { useShortcutKeys } from "@/hooks/useShortcutLabel";
import { useUiTranslation } from "@/lib/i18n/ui";

const NO_PROJECTS: Project[] = [];

/**
 * The project token that opens a new conversation's launch sentence ("Works in
 * [cadencr] · …"). Gone once the first prompt is sent: the project is fixed then.
 */
export const LaunchProjectPicker = memo(function LaunchProjectPicker({
  conversation,
}: {
  conversation: ProvisionalConversation;
}): ReactElement {
  const { projectId, isChanging, changeProject } = conversation;
  const { t } = useUiTranslation();
  const keys = useShortcutKeys("agent-launch-project");
  const { open, setOpen, query, setQuery, contentProps } = useBranchPickerOpen(
    !isChanging,
    "agent-launch-project",
  );
  const { data: projects = NO_PROJECTS } = useListProjects();
  const current = projects.find((project) => project.id === projectId);
  const phone = useIsMobile();
  const focusPrompt = useComposerEditorFocus();
  const picked = useRef(false);
  const pick = useCallback(
    (project: Project): void => {
      picked.current = true;
      setOpen(false);
      changeProject(project.id);
    },
    [changeProject, setOpen],
  );
  const { onCloseAutoFocus } = contentProps;
  // Back to the draft, which the change leaves as it is. Not on a phone,
  // where that would raise the keyboard over the sentence just edited.
  const restoreFocus = useCallback(
    (event: Event): void => {
      const toPrompt = picked.current && !phone && focusPrompt;
      picked.current = false;
      if (!toPrompt) return onCloseAutoFocus(event);
      event.preventDefault();
      toPrompt();
    },
    [focusPrompt, onCloseAutoFocus, phone],
  );
  const { add, isAdding, dialog } = useAddProject(changeProject);
  const busy = isChanging || isAdding;
  const label = t("conversation.newConversation.projectLabel", "Project: {{project}}", {
    project: current?.name ?? "",
  });
  return (
    <>
      <AdaptivePopover open={open} onOpenChange={setOpen}>
        <ShortcutTooltip
          label={label}
          keys={keys}
          disabled={open}
          above
          className={WORKTREE_SEGMENT_TOOLTIP}
        >
          <AdaptivePopoverTrigger asChild disabled={busy}>
            <button
              type="button"
              data-launch-project={projectId}
              className={WORKTREE_MANIFEST_SEGMENT}
              aria-label={label}
              aria-busy={busy}
            >
              {busy ? (
                <Loader2Icon className="size-3 shrink-0 animate-spin" aria-hidden />
              ) : (
                <ProjectBadge projectId={projectId} size="xs" />
              )}
              <span className="max-w-[220px] truncate">{current?.name}</span>
              <ChevronDownIcon className="size-3 shrink-0 opacity-70" aria-hidden />
            </button>
          </AdaptivePopoverTrigger>
        </ShortcutTooltip>
        <AdaptivePopoverContent
          className="w-80 max-w-[calc(100vw-2rem)] p-0"
          align="start"
          sheetTitle={t("conversation.newConversation.pickProject", "Choose a project")}
          sheetTitleVisible
          {...contentProps}
          onCloseAutoFocus={restoreFocus}
        >
          <ProjectList
            projects={projects}
            projectId={projectId}
            query={query}
            onQueryChange={setQuery}
            onPick={pick}
            onAdd={() => {
              setOpen(false);
              add();
            }}
          />
        </AdaptivePopoverContent>
      </AdaptivePopover>
      {dialog}
    </>
  );
});

const nameOf = (project: Project): string => project.name;

function ProjectList({
  projects,
  projectId,
  query,
  onQueryChange,
  onPick,
  onAdd,
}: {
  projects: Project[];
  projectId: number;
  query: string;
  onQueryChange: (query: string) => void;
  onPick: (project: Project) => void;
  onAdd: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const phone = useIsMobile();
  const renderRow = useCallback(
    ({ item, isActive, open }: FilteredVirtualListRowContext<Project>) => (
      <ProjectRow
        project={item}
        isActive={isActive}
        isSelected={item.id === projectId}
        onPick={open}
      />
    ),
    [projectId],
  );
  const { list, onKeyDown } = useFilteredVirtualList({
    items: projects,
    query,
    getLabel: nameOf,
    onPick,
    renderRow,
    height: phone ? 352 : 224,
    rowHeight: phone ? 44 : 32,
    emptyState: (
      <p className="p-3 text-center text-sm text-muted-foreground">
        {t("conversation.newConversation.noProjectMatch", "No project matches.")}
      </p>
    ),
  });
  return (
    <div className={BRANCH_PICKER_CLASS}>
      <BranchSearchField
        placeholder={t("conversation.newConversation.searchProjects", "Search projects…")}
        value={query}
        onChange={onQueryChange}
        onKeyDown={onKeyDown}
      />
      {list}
      <button
        type="button"
        onClick={onAdd}
        className="flex w-full items-center gap-2 border-t px-3 py-2 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground phone:min-h-11 phone:px-4"
      >
        <PlusIcon className="size-3.5 shrink-0" aria-hidden />
        {t("conversation.newConversation.addProject", "Add a project…")}
      </button>
    </div>
  );
}

function ProjectRow({
  project,
  isActive,
  isSelected,
  onPick,
}: {
  project: Project;
  isActive: boolean;
  isSelected: boolean;
  onPick: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      data-project-option={project.id}
      aria-current={isSelected || undefined}
      onClick={onPick}
      className={`${branchRowClass({ isSelected, isActive })} px-3`}
    >
      {/* A logo is wider than a dot: one width for both keeps the names aligned. */}
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <ProjectBadge projectId={project.id} />
      </span>
      <span className="min-w-0 flex-1 truncate">{project.name}</span>
      {isSelected && <CheckIcon className="size-3.5 shrink-0" aria-hidden />}
    </button>
  );
}
