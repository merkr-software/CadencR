import { useCallback, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  useRevealFileInFileManager,
  type useOpenDiffInEditor,
} from "@/components/diff/OpenDiffInEditorContext";
import { formatFileLocation } from "@/components/prompt-editor/file-reference";
import { useTouchLongPress } from "@/hooks/useTouchLongPress";
import { translateUi } from "@/lib/i18n/ui";
import { useMachineScope } from "@/lib/mesh/machine-scope";
import { machineDisplayName, useMachineRegistryStore } from "@/stores/machine-registry-store";
import { fileLinkDataAttributes, isFolderTarget, type FileLinkTarget } from "./file-link-target";
import { FileLinkTouchMenu } from "./FileLinkTouchMenu";
import { isSelectingLinkText } from "./link-selection";
import { referenceLinkProps } from "./reference-link-props";

const FILE_LINK_CLASS =
  "rounded-sm font-semibold text-[var(--acc-cyan)] underline decoration-[var(--acc-cyan)]/50 underline-offset-2 hover:bg-[var(--acc-cyan)]/10";

/**
 * A link to a file, or to a folder, which no editor opens: the file manager shows
 * it. `source` makes it a prompt's reference: `children` is then the token.
 */
export function FileReferenceLink({
  reference,
  openInEditor,
  source,
  children,
}: {
  reference: FileLinkTarget;
  openInEditor: ReturnType<typeof useOpenDiffInEditor>;
  source?: string;
  children: ReactNode;
}): ReactElement {
  const anchorRef = useRef<HTMLAnchorElement | null>(null);
  // Mounted on the first long press, then kept for its exit animation.
  const [touchMenu, setTouchMenu] = useState<"unmounted" | "open" | "closed">("unmounted");
  const openTouchMenu = useCallback(() => setTouchMenu("open"), []);
  const longPress = useTouchLongPress(openTouchMenu);
  const openFile = openInEditor
    ? (file: FileLinkTarget) => openInEditor(file.path, file.line, file.col)
    : null;
  const revealFolder = useRevealFileInFileManager();
  // In a conversation shown from another machine the file is there: say so
  // rather than offer an editor of this machine.
  const machine = useMachineScope();
  const machineName = useMachineRegistryStore((state) =>
    machine ? machineDisplayName(state, machine) : null,
  );
  const location = formatFileLocation(reference);
  // Translated only there: local transcripts render many file links.
  const elsewhere =
    machineName && !openFile
      ? translateUi("mesh.conversation.fileOnMachine", "This file is on {{machine}}", {
          machine: machineName,
        })
      : undefined;
  return (
    <>
      <a
        ref={anchorRef}
        href="#"
        {...fileLinkDataAttributes(reference)}
        // A long press opens the link's own menu: iOS's link preview (of "#")
        // would cover it.
        style={{ WebkitTouchCallout: "none" }}
        title={elsewhere ? `${location} — ${elsewhere}` : location}
        {...referenceLinkProps(source, FILE_LINK_CLASS)}
        data-elsewhere={elsewhere ? "" : undefined}
        onPointerDown={longPress.onPointerDown}
        onPointerMove={longPress.onPointerMove}
        onPointerUp={longPress.onPointerUp}
        onPointerCancel={longPress.onPointerCancel}
        onContextMenu={longPress.onContextMenu}
        onClick={(event) => {
          event.preventDefault();
          if (longPress.consumeLongPressClick()) return;
          if (isSelectingLinkText(event.currentTarget)) return;
          if (isFolderTarget(reference)) revealFolder?.(reference.path);
          else openFile?.(reference);
        }}
      >
        {children}
      </a>
      {touchMenu !== "unmounted" && (
        <FileLinkTouchMenu
          open={touchMenu === "open"}
          onOpenChange={(open) => setTouchMenu(open ? "open" : "closed")}
          target={reference}
          anchorRef={anchorRef}
          openFile={openFile}
        />
      )}
    </>
  );
}
