import { useUiTranslation, UiTrans } from "@/lib/i18n/ui";
import { memo, useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useGetProjectSettings } from "@/api/generated";
import { settingsArrayToMap } from "@/api/settings";
import { createsBranch } from "@/lib/worktree-mode";
import { useGuideMoment } from "@/lib/guides/useGuideMoment";
import { LAUNCH_SENTENCE_CLASS } from "../agent-session/meta-bar-chip-styles";
import { WorktreeChip, type WorktreeChipProps } from "../agent-session/WorktreeChip";
import { useSettledWorkspaceActive } from "../workspace-pool/workspace-activity";

const DEFAULT_BRANCH_PREFIX = "feature/";

/**
 * The first prompt's launch line, at the top of the composer card: where the
 * agent will write code, stated as one editable sentence —
 * "Runs in [New worktree] from [main] · branch feature/… named from your prompt".
 *
 * It answers the heaviest decision of a new conversation before Send, not
 * after: a new branch's name is shown as its prefix plus an honest "named
 * from your prompt" (the backend names it from the auto-generated title).
 * Working in the project folder is a legitimate choice, so it gets no warning.
 */
export const LaunchManifest = memo(function LaunchManifest(
  props: WorktreeChipProps & {
    /** The machine token ("Runs on [machine] in …"), when other machines are paired. */
    machinePicker?: ReactNode;
    /** Below the sentence: a start on another machine, or why it failed. */
    machineStatus?: ReactNode;
  },
): ReactElement | null {
  const { t } = useUiTranslation();
  const { worktreeProjectId, worktreeMode, machinePicker, machineStatus, ...chip } = props;
  const { data: projectSettings } = useGetProjectSettings(worktreeProjectId ?? 0, {
    query: { enabled: worktreeProjectId != null && createsBranch(worktreeMode) },
  });
  // The schedule editor, which binds no shortcut, is not a first use.
  const { isOnConversationPage, sentenceRef } = useOnConversationPage();
  const isOnScreen = useSettledWorkspaceActive();
  useGuideMoment("worktrees", isOnConversationPage && isOnScreen && chip.enableShortcuts !== false);
  if (worktreeProjectId == null || !worktreeMode) return null;
  const prefix =
    settingsArrayToMap(projectSettings)["branch_prefix"]?.trim() || DEFAULT_BRANCH_PREFIX;

  return (
    <>
      <div ref={sentenceRef} data-launch-manifest className={LAUNCH_SENTENCE_CLASS}>
        {machinePicker ? (
          <>
            <span className="mr-0.5">
              {t("conversation.composer.launchManifest.runsOn", "Runs on")}
            </span>
            {machinePicker}
            <span className="mx-0.5">{t("conversation.composer.launchManifest.in", "in")}</span>
          </>
        ) : (
          <span className="mr-0.5">
            {t("conversation.composer.launchManifest.runsIn", "Runs in")}
          </span>
        )}
        <WorktreeChip
          {...chip}
          worktreeProjectId={worktreeProjectId}
          worktreeMode={worktreeMode}
          variant="manifest"
        />
        {createsBranch(worktreeMode) && (
          <span className="inline-flex min-w-0 items-center gap-1">
            <span aria-hidden>·</span>
            <UiTrans
              i18nKey="conversation.composer.launchManifest.branch"
              defaults="branch <branch>{{prefix}}…</branch> named from your prompt"
              values={{ prefix }}
              components={{
                branch: <code className="truncate font-mono text-[11.5px] text-foreground/80" />,
              }}
            />
          </span>
        )}
      </div>
      {machineStatus}
    </>
  );
});

/** Whether the sentence is shown, and not in a pane of the Agents page. */
function useOnConversationPage() {
  const [isOnConversationPage, setIsOnConversationPage] = useState(false);
  const [sentence, sentenceRef] = useState<HTMLElement | null>(null);
  // Not in the ref: a tab's content is created apart, then put in its pane.
  useEffect(() => {
    setIsOnConversationPage(sentence !== null && sentence.closest("[data-agent-pane]") === null);
  }, [sentence]);
  return { isOnConversationPage, sentenceRef };
}
