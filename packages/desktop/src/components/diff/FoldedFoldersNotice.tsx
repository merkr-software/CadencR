import { memo, type ReactElement } from "react";
import type { ChangedFile } from "@/api/generated";
import { displayGitPath } from "@/lib/git-display-path";
import { useUiTranslation } from "@/lib/i18n/ui";

const MAX_NAMED_FOLDERS = 5;

/**
 * Untracked folders too large to list file by file (`folded_files`). They take
 * no row in the diff, which has nothing to show for them, but the user is told
 * what the list leaves out.
 */
export const FoldedFoldersNotice = memo(function FoldedFoldersNotice({
  folders,
}: {
  folders: readonly ChangedFile[];
}): ReactElement | null {
  const { t } = useUiTranslation();
  if (folders.length === 0) return null;
  const largestFirst = [...folders].sort(
    (left, right) => (right.folded_files ?? 0) - (left.folded_files ?? 0),
  );
  const count = folders.reduce((total, folder) => total + (folder.folded_files ?? 0), 0);
  const named = largestFirst
    .slice(0, MAX_NAMED_FOLDERS)
    .map((folder) => displayGitPath(folder.file));
  const more = folders.length - named.length;
  return (
    <div
      role="status"
      className="space-y-0.5 border-b border-border px-4 py-2 text-xs text-muted-foreground"
    >
      <p>
        {t(
          "workspace.git.foldedFolders.notListed",
          "{{count, number}} files in large untracked folders are not listed.",
          {
            count,
            defaultValue_one: "{{count, number}} file in large untracked folders is not listed.",
          },
        )}{" "}
        {t(
          "workspace.git.foldedFolders.ignoreHint",
          "If they are generated data, add the folders to .gitignore.",
        )}
      </p>
      <p className="truncate font-mono text-foreground" title={named.join("\n")}>
        {named.join(", ")}
        {more > 0 && (
          <span className="font-sans text-muted-foreground">
            {" "}
            {t("workspace.git.foldedFolders.moreFolders", "and {{count, number}} more folders", {
              count: more,
              defaultValue_one: "and {{count, number}} more folder",
            })}
          </span>
        )}
      </p>
    </div>
  );
});
