import { memo, useCallback } from "react";
import { FolderOpenIcon } from "lucide-react";
import type { PathOrigin } from "@/api/generated";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { revealAbsolutePath } from "@/hooks/useFileTreeMutations";
import { isDesktopShell } from "@/lib/desktop-bridge";
import { useUiTranslation } from "@/lib/i18n/ui";

interface EditorExternalFileBannerProps {
  origin: PathOrigin;
  resolvedPath: string;
  readonly: boolean;
  remapped: boolean;
}

/**
 * Compact context bar shown above the editor when a buffer comes from outside
 * the feature's active worktree (e.g. a symlink into the main repository, an
 * external disk file, a deleted-worktree remap, or a read-only file).
 */
export const EditorExternalFileBanner = memo(function EditorExternalFileBanner({
  origin,
  resolvedPath,
  readonly,
  remapped,
}: EditorExternalFileBannerProps) {
  const { t } = useUiTranslation();
  const showReveal = isDesktopShell();

  const handleReveal = useCallback(() => {
    void revealAbsolutePath(resolvedPath);
  }, [resolvedPath]);

  const badgeLabel =
    origin === "main_repository"
      ? t("workspace.editor.externalBanner.mainRepository", "Main repository")
      : origin === "external"
        ? t("workspace.editor.externalBanner.externalFile", "External file")
        : remapped
          ? t("workspace.editor.externalBanner.remapped", "Remapped")
          : null;

  return (
    <div className="bg-muted/40 flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-3 py-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {badgeLabel && <Badge variant="outline">{badgeLabel}</Badge>}
        {readonly && (
          <Badge variant="outline">
            {t("workspace.editor.externalBanner.readOnly", "Read-only")}
          </Badge>
        )}
      </div>
      <span
        className="min-w-24 flex-1 truncate font-mono text-xs text-muted-foreground"
        title={resolvedPath}
      >
        {resolvedPath}
      </span>
      {showReveal && (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto h-6 max-w-full shrink-0 gap-1.5 px-2 text-xs"
          onClick={handleReveal}
        >
          <FolderOpenIcon className="size-3 shrink-0" />
          <span className="truncate">
            {t("workspace.editor.editorSubTabs.revealInFileManager", "Reveal in File Manager")}
          </span>
        </Button>
      )}
    </div>
  );
});
