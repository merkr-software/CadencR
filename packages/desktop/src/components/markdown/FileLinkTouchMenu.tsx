import type { ReactElement, RefObject } from "react";
import { AdaptivePopover, AdaptivePopoverContent } from "@/components/PhoneSheetMenu";
import { PHONE_SHEET_ROW_CLASS, useInPhoneSheet } from "@/components/PhoneSheet";
import { useRevealFileInFileManager } from "@/components/diff/OpenDiffInEditorContext";
import { formatFileLocation } from "@/components/prompt-editor/file-reference";
import { PopoverAnchor } from "@/components/ui/popover";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";
import { fileLinkActions, type FileLinkTarget } from "./file-link-target";
import { FileLinkPathPreview } from "./FileLinkPathPreview";

interface FileLinkTouchMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: FileLinkTarget;
  anchorRef: RefObject<HTMLAnchorElement | null>;
  openFile: ((target: FileLinkTarget) => void) | null;
}

/**
 * The menu a long press on a file link opens: the full path, then Copy and
 * Open. A bottom sheet on the phone layout, a popover under the link on a
 * tablet. The link mounts it on its first long press and keeps it for the
 * exit animation, so a transcript full of links pays for none of it.
 */
export function FileLinkTouchMenu({
  open,
  onOpenChange,
  target,
  anchorRef,
  openFile,
}: FileLinkTouchMenuProps): ReactElement {
  const { t } = useUiTranslation();
  return (
    <AdaptivePopover open={open} onOpenChange={onOpenChange}>
      <FileLinkTouchMenuAnchor anchorRef={anchorRef} />
      <AdaptivePopoverContent
        align="start"
        aria-label={t("conversation.stream.fileLinkMenu.title", "File")}
        className="w-80 max-w-[calc(100vw-2rem)] p-1"
        sheetTitle={t("conversation.stream.fileLinkMenu.title", "File")}
        sheetTitleVisible
        sheetRows
      >
        <FileLinkTouchMenuBody
          target={target}
          openFile={openFile}
          onDone={() => onOpenChange(false)}
        />
      </AdaptivePopoverContent>
    </AdaptivePopover>
  );
}

/** A popover needs the link as its anchor; a sheet has none. */
function FileLinkTouchMenuAnchor({
  anchorRef,
}: {
  anchorRef: RefObject<HTMLAnchorElement | null>;
}): ReactElement | null {
  const inSheet = useInPhoneSheet();
  if (inSheet) return null;
  return <PopoverAnchor virtualRef={anchorRef} />;
}

function FileLinkTouchMenuBody({
  target,
  openFile,
  onDone,
}: {
  target: FileLinkTarget;
  openFile: ((target: FileLinkTarget) => void) | null;
  onDone: () => void;
}): ReactElement {
  const inSheet = useInPhoneSheet();
  const revealInFileManager = useRevealFileInFileManager();
  const revealFile = revealInFileManager
    ? (file: FileLinkTarget) => revealInFileManager(file.path)
    : null;
  return (
    <>
      <FileLinkPathPreview
        path={formatFileLocation(target)}
        className={inSheet ? "mx-2 mb-2" : "m-1 mb-1.5"}
      />
      {fileLinkActions(target, openFile, revealFile).map(({ id, icon: Icon, label, run }) => (
        <button
          key={id}
          type="button"
          onClick={() => {
            onDone();
            run();
          }}
          className={cn(
            PHONE_SHEET_ROW_CLASS,
            "[&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
            !inSheet && "min-h-9 gap-2 rounded-sm",
          )}
        >
          <Icon />
          {label}
        </button>
      ))}
    </>
  );
}
