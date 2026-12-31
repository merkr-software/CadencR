import { useMemo, type ReactElement } from "react";
import { useQueries } from "@tanstack/react-query";
import { getResolveEditorPathQueryOptions, useListProjects } from "@/api/generated";
import { useComposerContext, useComposerDraftText } from "@/components/composer/ComposerContext";
import {
  parsePromptReferences,
  type PromptReference,
} from "@/components/prompt-editor/prompt-syntax";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import type { ProvisionalConversation } from "@/hooks/useProvisionalConversation";
import { apiErrorCode } from "@/lib/api-errors";
import { useUiTranslation } from "@/lib/i18n/ui";
import type { SlashCommand } from "@/lib/slash-command";
import { useComposerContextItems } from "@/stores/composer-context-store";

const CHECK_DELAY_MS = 400;
/** More than anyone reads: past it, the rest is counted. */
const MAX_FILES_CHECKED = 20;
const MAX_LINES = 3;
/** Commands Cadencr answers itself, whatever the project offers. */
const APP_COMMANDS = new Set(["clear", "compact"]);

/**
 * What the draft kept from the project it was started in and that the new one
 * may not have: said, never removed, and never in the way of Send.
 */
export function DraftProjectNotice({
  conversation,
}: {
  conversation: ProvisionalConversation;
}): ReactElement | null {
  const { t } = useUiTranslation();
  const { projectId, hasMoved } = conversation;
  const { data: projects } = useListProjects();
  const nameOf = (id: number): string => projects?.find((project) => project.id === id)?.name ?? "";
  const missing = useMissingReferences(projectId, hasMoved);
  const foreign = useForeignContext(projectId);
  const lines = [
    ...missing.map((item) => ({
      key: item,
      text: t("conversation.newConversation.notFound", "{{item}} not found in {{project}}", {
        item,
        project: nameOf(projectId),
      }),
    })),
    ...foreign.map((item) => ({
      key: item.id,
      text: t("conversation.newConversation.fromProject", "“{{item}}” comes from {{project}}", {
        item: item.label,
        project: nameOf(item.projectId),
      }),
    })),
  ];
  if (lines.length === 0) return null;
  const hidden = lines.length - MAX_LINES;
  return (
    <ul
      data-draft-project-notice
      role="status"
      className="mx-1.5 space-y-0.5 px-1.5 pt-2 text-[12px] leading-snug text-(--acc-orange)"
    >
      {lines.slice(0, MAX_LINES).map((line) => (
        <li key={line.key} className="wrap-anywhere">
          {line.text}
        </li>
      ))}
      {hidden > 0 && (
        <li>
          {t("conversation.newConversation.moreMissing", "and {{count}} more", { count: hidden })}
        </li>
      )}
    </ul>
  );
}

/** The files and the command the draft names that this project does not have. */
function useMissingReferences(projectId: number, enabled: boolean): string[] {
  const draft = useDebouncedValue(useComposerDraftText(), CHECK_DELAY_MS);
  const { slashCommands } = useComposerContext();
  const references = useMemo(() => (enabled ? referencesOf(draft) : []), [draft, enabled]);
  const paths = useMemo(() => {
    const files = references.flatMap((item) => (item.kind === "file" ? [item.path] : []));
    return [...new Set(files)].slice(0, MAX_FILES_CHECKED);
  }, [references]);
  // A check that fails for another reason proves nothing: only a file that is
  // not there is named.
  const files = useQueries({
    queries: paths.map((path) => ({
      ...getResolveEditorPathQueryOptions({ project_id: projectId, file_path: path }),
      retry: false,
      staleTime: 30_000,
    })),
    combine: (results) =>
      paths.filter((_, index) => apiErrorCode(results[index]?.error) === "NOT_FOUND"),
  });
  const command = missingCommand(references, slashCommands);
  return [...(command ? [command] : []), ...files.map((path) => `@${path}`)];
}

/** What the draft names, code left out: a path in a snippet is not a file it asks to read. */
export function referencesOf(draft: string): PromptReference[] {
  return parsePromptReferences(draft.trimStart()).map(({ reference }) => reference);
}

/** The skill or command the draft starts with, once the project's own list is known to lack it. */
export function missingCommand(
  references: readonly PromptReference[],
  commands: readonly SlashCommand[] | undefined,
): string | null {
  const command = references.find((item) => item.kind === "command");
  if (!command || !commands?.length || APP_COMMANDS.has(command.name)) return null;
  return commands.some(({ name }) => name === command.name) ? null : `/${command.name}`;
}

/** Excerpts, tickets and pull requests gathered while the draft was in another project. */
function useForeignContext(
  projectId: number,
): Array<{ id: string; label: string; projectId: number }> {
  const { composerKey } = useComposerContext();
  const items = useComposerContextItems(composerKey);
  return items.flatMap(({ id, kind, label, projectId: from }) =>
    from !== undefined && from !== projectId && kind !== "pasted"
      ? [{ id, label, projectId: from }]
      : [],
  );
}
