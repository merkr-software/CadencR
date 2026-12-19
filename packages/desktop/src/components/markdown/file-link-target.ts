import { ClipboardCopyIcon, FolderOpenIcon, SquareArrowOutUpRightIcon } from "lucide-react";
import type { ComponentType } from "react";
import type { ParsedFileReferenceHref } from "@/components/prompt-editor/file-reference";
import { copyToClipboard } from "@/lib/clipboard";
import { translateUi } from "@/lib/i18n/ui";

/** A file an agent's message links to, as the link names it. */
export type FileLinkTarget = ParsedFileReferenceHref;

/**
 * Data attributes a rendered file link carries, so a menu around the whole
 * message (the transcript's right-click menu) can tell which link the event
 * is on without a context or a menu per link.
 */
const FILE_LINK_PATH_ATTR = "data-file-path";
const FILE_LINK_LINE_ATTR = "data-file-line";
const FILE_LINK_COL_ATTR = "data-file-col";

export function fileLinkDataAttributes(target: FileLinkTarget): Record<string, string | undefined> {
  return {
    [FILE_LINK_PATH_ATTR]: target.path,
    [FILE_LINK_LINE_ATTR]: target.line === undefined ? undefined : String(target.line),
    [FILE_LINK_COL_ATTR]: target.col === undefined ? undefined : String(target.col),
  };
}

/**
 * The file link at (or around) `node`, or `null` off any file link. The
 * attributes come from an already parsed target, so they read back as is.
 */
export function fileLinkTargetAt(node: EventTarget | null): FileLinkTarget | null {
  if (!(node instanceof Element)) return null;
  const link = node.closest(`[${FILE_LINK_PATH_ATTR}]`);
  const path = link?.getAttribute(FILE_LINK_PATH_ATTR);
  if (!link || !path) return null;
  const line = link.getAttribute(FILE_LINK_LINE_ATTR);
  const col = link.getAttribute(FILE_LINK_COL_ATTR);
  return {
    path,
    ...(line === null ? {} : { line: Number(line) }),
    ...(line === null || col === null ? {} : { col: Number(col) }),
  };
}

/** `path`, `path:line` or `path:line:col`: the form editors and terminals jump to. */
export function formatFileLocation(target: FileLinkTarget): string {
  if (target.line === undefined) return target.path;
  return target.col === undefined
    ? `${target.path}:${target.line}`
    : `${target.path}:${target.line}:${target.col}`;
}

export interface FileLinkAction {
  id: "copy-path" | "copy-location" | "open" | "reveal";
  icon: ComponentType<{ className?: string }>;
  label: string;
  run: () => void;
}

/**
 * What a file link's menu offers, for both renderings: the transcript's
 * right-click menu on desktop, the long-press sheet or popover on touch.
 */
export function fileLinkActions(
  target: FileLinkTarget,
  openFile: ((target: FileLinkTarget) => void) | null,
  revealFile: ((target: FileLinkTarget) => void) | null = null,
): FileLinkAction[] {
  const location = formatFileLocation(target);
  const copy = (text: string): void => {
    void copyToClipboard(
      text,
      translateUi("conversation.stream.fileLinkMenu.pathCopied", "Path copied"),
    );
  };
  const actions: FileLinkAction[] = [
    {
      id: "copy-path",
      icon: ClipboardCopyIcon,
      label: translateUi("conversation.stream.fileLinkMenu.copyPath", "Copy path"),
      run: () => copy(target.path),
    },
  ];
  if (location !== target.path) {
    actions.push({
      id: "copy-location",
      icon: ClipboardCopyIcon,
      label: translateUi(
        "conversation.stream.fileLinkMenu.copyPathWithLine",
        "Copy path with line",
      ),
      run: () => copy(location),
    });
  }
  if (openFile) {
    actions.push({
      id: "open",
      icon: SquareArrowOutUpRightIcon,
      label: translateUi("conversation.stream.fileLinkMenu.openFile", "Open file"),
      run: () => openFile(target),
    });
  }
  if (revealFile) {
    actions.push({
      id: "reveal",
      icon: FolderOpenIcon,
      label: translateUi(
        "conversation.stream.fileLinkMenu.revealInFileManager",
        "Reveal in File Manager",
      ),
      run: () => revealFile(target),
    });
  }
  return actions;
}
