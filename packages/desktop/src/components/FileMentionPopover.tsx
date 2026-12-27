import { memo, type ReactElement } from "react";
import { FolderIcon, Loader2Icon } from "lucide-react";
import { HighlightedText, positionsToRanges } from "@/components/command-palette/PaletteText";
import { FileSymbolIcon } from "@/components/editor/file-icons";
import type { MentionItem } from "@/hooks/useFileMention";
import type { FileSearchGaps } from "@/lib/file-search-notes";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  ComposerPopover,
  ComposerPopoverMeta,
  ComposerPopoverOption,
} from "./composer/ComposerPopover";
import type { PickerPhase } from "./composer/picker/usePicker";
import { FileSearchNotes } from "./FileSearchNotes";

interface FileMentionPopoverProps {
  listId: string;
  query: string;
  phase: PickerPhase;
  items: readonly MentionItem[];
  /** The query names none of the items: they only hold its letters. */
  isGuess?: boolean;
  /** -1 while no item is active. */
  selectedIndex: number;
  onSelect: (item: MentionItem) => void;
  maxHeight?: number;
  /** Why the files could not be listed, if they could not. */
  error?: string | null;
  /** What the search behind `items` couldn't cover. */
  gaps?: FileSearchGaps;
}

const FileMentionRow = memo(function FileMentionRow({
  listId,
  index,
  item,
  selected,
  onSelect,
}: {
  listId: string;
  index: number;
  item: MentionItem;
  selected: boolean;
  onSelect: (item: MentionItem) => void;
}): ReactElement {
  const path = item.isDir ? item.path.slice(0, -1) : item.path;
  const nameStart = path.lastIndexOf("/") + 1;
  const name = path.slice(nameStart);
  return (
    <ComposerPopoverOption
      listId={listId}
      index={index}
      selected={selected}
      title={item.path}
      onSelect={() => onSelect(item)}
    >
      {item.isDir ? (
        // The glyph of the token it inserts (`prompt-reference.css`).
        <FolderIcon className="size-4 shrink-0 fill-[var(--acc-cyan)] stroke-none" />
      ) : (
        <FileSymbolIcon fileName={name} className="flex size-4 shrink-0 items-center" />
      )}
      <span className="composer-picker-name max-w-[70%] shrink-0 truncate font-medium">
        <HighlightedText text={name} ranges={positionsToRanges(item.positions, nameStart)} />
        {item.isDir ? "/" : ""}
      </span>
      {nameStart > 0 && (
        // rtl truncation keeps the deepest folders visible
        <ComposerPopoverMeta dir="rtl">
          <bdi>{path.slice(0, nameStart - 1)}</bdi>
        </ComposerPopoverMeta>
      )}
    </ComposerPopoverOption>
  );
});

export function FileMentionPopover({
  listId,
  query,
  phase,
  items,
  isGuess = false,
  selectedIndex,
  onSelect,
  maxHeight,
  error = null,
  gaps,
}: FileMentionPopoverProps): ReactElement {
  const { t } = useUiTranslation();
  let status: ReactElement | string | null = null;
  if (items.length === 0 && !error) {
    status =
      phase === "pending" ? (
        <>
          <Loader2Icon className="size-3 animate-spin" />
          {t("conversation.composer.fileMentionPopover.searching", "Searching files…")}
        </>
      ) : query === "" ? (
        t("conversation.composer.fileMentionPopover.noFiles", "No files in this project yet")
      ) : (
        t("conversation.composer.fileMentionPopover.noMatch", "No file matches “{{query}}”", {
          query,
        })
      );
  }
  return (
    <ComposerPopover
      listId={listId}
      label={t("conversation.composer.fileMentionPopover.files", "Files")}
      maxHeight={maxHeight}
      selectedIndex={selectedIndex}
      busy={phase === "pending"}
      status={status}
      notice={error}
      note={
        error ? null : (
          <>
            <FileSearchNotes
              gaps={gaps}
              className="shrink-0 border-b border-border/60 px-3 py-1.5"
            />
            {isGuess && (
              <div role="status" className="shrink-0 px-3 pt-2 text-xs text-muted-foreground">
                {t(
                  "conversation.composer.fileMentionPopover.noCloseMatch",
                  "No close match for “{{query}}”",
                  { query },
                )}
              </div>
            )}
          </>
        )
      }
    >
      {items.map((item, index) => (
        <FileMentionRow
          key={item.path}
          listId={listId}
          index={index}
          item={item}
          selected={index === selectedIndex}
          onSelect={onSelect}
        />
      ))}
    </ComposerPopover>
  );
}
