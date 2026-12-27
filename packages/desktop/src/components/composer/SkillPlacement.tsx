import { useEffect, useMemo, type ReactElement } from "react";
import { Loader2 } from "lucide-react";
import { useListVirtualSkills } from "@/api/generated";
import type { ProjectGit } from "@/hooks/useProjectGit";
import { Button } from "@/components/ui/button";
import { apiErrorMessage } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import { hasVirtualSkillParameters } from "@/lib/virtual-skill-config";
import { typedSkillFlags, virtualSkillCommandOf } from "@/lib/virtual-skill-flags";

export type SkillNotice =
  | { status: "requires-git"; command: string; unborn: boolean }
  | { status: "loading"; command: string }
  | { status: "error"; command: string; error: unknown; retry: () => void };

/** Live and scheduled prompts must agree on both suggestions and typed commands. */
export function useSkillPlacement(text: string, git: ProjectGit | null, enabled = true) {
  const {
    data: skills,
    isLoading,
    isError,
    error,
    refetch,
  } = useListVirtualSkills({
    query: { enabled, staleTime: Infinity },
  });
  const command = enabled ? virtualSkillCommandOf(text) : null;
  const skill = command ? skills?.find((entry) => entry.command === command) : undefined;
  const projectOnly = git != null && !git.branch;
  const canSuggest = useMemo(() => {
    if (!projectOnly) return undefined;
    // The standalone side question doesn't use the orchestration catalog.
    const allowed = new Set(["cadencr:side"]);
    for (const { command, parameters } of skills ?? []) {
      if (command === "cadencr:review") continue;
      if (parameters.worktrees.length && !parameters.worktrees.includes("project")) continue;
      allowed.add(command);
    }
    return (name: string) => !name.startsWith("cadencr:") || allowed.has(name);
  }, [projectOnly, skills]);

  // Embedded sessions defer Git until a tab or a placement needs it.
  const pendingGit =
    !!skill?.parameters.worktrees.length && git != null && git.hasGit === undefined;
  const openingMenu = enabled && /^\s*[/$]\S*$/.test(text);
  useEffect(() => {
    if ((pendingGit || openingMenu) && git && git.hasGit === undefined && !git.error) git.retry();
  }, [pendingGit, openingMenu, git]);

  const notice = useMemo((): SkillNotice | null => {
    if (!command || command === "cadencr:side") return null;
    if (pendingGit)
      return git.error
        ? { status: "error", command, error: git.error, retry: git.retry }
        : { status: "loading", command };
    if (projectOnly && skill) {
      const { worktree: explicit } = typedSkillFlags(text, skill);
      if (!canSuggest?.(command) || (explicit && explicit !== "project")) {
        return { status: "requires-git", command, unborn: git.hasGit === true };
      }
    }
    if (isError) return { status: "error", command, error, retry: () => void refetch() };
    if (isLoading) return { status: "loading", command };
    return null;
  }, [
    command,
    error,
    git,
    isError,
    isLoading,
    pendingGit,
    projectOnly,
    refetch,
    skill,
    text,
    canSuggest,
  ]);
  const configurable = !notice && skill && hasVirtualSkillParameters(skill) ? skill : undefined;
  return useMemo(
    () => ({ configurable, canSuggest, notice, projectOnly }),
    [configurable, canSuggest, notice, projectOnly],
  );
}

export function SkillPlacementNotice({ state }: { state: SkillNotice }): ReactElement {
  const { t } = useUiTranslation();
  if (state.status === "requires-git") {
    return (
      <p
        data-stack-tone="neutral"
        className="px-3 py-2 text-xs text-muted-foreground"
        role="status"
      >
        {state.unborn
          ? t("workspace.git.beforeFirstCommit", "Worktrees are available after the first commit.")
          : t("workspace.git.commandRequiresGit", "/{{command}} requires a Git repository.", {
              command: state.command,
            })}
      </p>
    );
  }
  if (state.status === "loading") {
    return (
      <div
        data-stack-tone="neutral"
        className="flex h-8 shrink-0 items-center gap-2 px-3 text-[11px] text-muted-foreground"
        role="status"
      >
        <Loader2 className="size-3 animate-spin" aria-hidden />
        {t("conversation.composer.virtualSkillWizard.loadingOptions", "Loading /{{command}}…", {
          command: state.command,
        })}
      </div>
    );
  }
  return (
    <div
      data-stack-tone="neutral"
      className="flex items-center gap-2 px-3 py-2 text-xs text-destructive"
      role="alert"
    >
      {apiErrorMessage(
        state.error,
        t(
          "conversation.composer.virtualSkillWizard.loadOptionsFailed",
          "Could not load the options of /{{command}}.",
          { command: state.command },
        ),
      )}
      <Button size="sm" variant="outline" type="button" onClick={state.retry}>
        {t("common.retry", "Retry")}
      </Button>
    </div>
  );
}
