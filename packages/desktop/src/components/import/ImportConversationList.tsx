import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Folder, GitBranch } from "lucide-react";
import { Virtuoso } from "react-virtuoso";
import { Checkbox } from "@/components/ui/checkbox";
import { useScrollParentOffsetSync } from "@/hooks/useScrollParentOffsetSync";
import { useUiTranslation } from "@/lib/i18n/ui";
import {
  groupByPlace,
  isImportable,
  selectionState,
  type ImportCandidate,
  type ImportGroup,
} from "@/lib/imports/import-candidates";
import { scrollParentOf } from "@/lib/scroll-parent";
import { ImportConversationRow } from "./ImportConversationRow";

interface ImportConversationListProps {
  candidates: readonly ImportCandidate[];
  selected: ReadonlySet<string>;
  /** The conversations a run is importing. */
  busy: ReadonlySet<string>;
  onToggle: (candidates: readonly ImportCandidate[]) => void;
}

type ListEntry =
  | { key: string; group: ImportGroup; candidate?: undefined }
  | { key: string; candidate: ImportCandidate };

function listEntries(groups: readonly ImportGroup[]): ListEntry[] {
  return groups.flatMap((group) => [
    { key: `place:${group.location.path}`, group },
    ...group.candidates.map((candidate) => ({ key: candidate.key, candidate })),
  ]);
}

/**
 * The conversations under the place they ran in. It scrolls with the page,
 * not in a box of its own, and mounts only the rows near the viewport.
 */
export const ImportConversationList = memo(function ImportConversationList({
  candidates,
  selected,
  busy,
  onToggle,
}: ImportConversationListProps): ReactElement {
  const entries = useMemo(() => listEntries(groupByPlace(candidates)), [candidates]);
  // `undefined` until the anchor mounts; `null` when nothing above it scrolls.
  const [scroller, setScroller] = useState<HTMLElement | null | undefined>(undefined);
  const listRef = useRef<HTMLDivElement | null>(null);
  const anchor = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    if (node) setScroller(scrollParentOf(node));
  }, []);
  useScrollParentOffsetSync(listRef, scroller ?? null);
  const toggleOne = useCallback(
    (candidate: ImportCandidate): void => onToggle([candidate]),
    [onToggle],
  );
  return (
    <div ref={anchor} onKeyDown={moveRowFocus}>
      {scroller === undefined ? null : (
        <Virtuoso
          customScrollParent={scroller ?? undefined}
          useWindowScroll={scroller === null}
          data={entries}
          computeItemKey={(_, entry) => entry.key}
          increaseViewportBy={400}
          itemContent={(_, entry) =>
            entry.candidate ? (
              <ImportConversationRow
                candidate={entry.candidate}
                selected={selected.has(entry.key)}
                busy={busy.has(entry.key)}
                onToggle={toggleOne}
              />
            ) : (
              <PlaceHeader
                group={entry.group}
                selected={selected}
                busy={busy}
                onToggle={onToggle}
              />
            )
          }
        />
      )}
    </div>
  );
});

/** Up and Down walk the checkboxes, as Tab does. */
function moveRowFocus(event: KeyboardEvent<HTMLElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const boxes = [
    ...event.currentTarget.querySelectorAll<HTMLElement>("[data-import-checkbox]:not(:disabled)"),
  ];
  const index = boxes.findIndex((box) => box === document.activeElement);
  if (index === -1) return;
  event.preventDefault();
  boxes[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
}

function PlaceHeader({
  group,
  selected,
  busy,
  onToggle,
}: {
  group: ImportGroup;
  selected: ReadonlySet<string>;
  busy: ReadonlySet<string>;
  onToggle: (candidates: readonly ImportCandidate[]) => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const { kind, branch, path } = group.location;
  const isProject = kind === "project";
  const Icon = isProject ? Folder : GitBranch;
  const name = isProject
    ? t("conversation.import.projectFolder", "Project folder")
    : (branch ?? t("conversation.import.detachedWorktree", "Worktree without a branch"));
  const selectable = group.candidates.filter((one) => isImportable(one) && !busy.has(one.key));
  return (
    <div className="flex min-h-10 items-center gap-3 border-y border-border/60 bg-muted/30 px-5 py-1.5 phone:min-h-12 phone:px-4">
      <Checkbox
        data-import-checkbox=""
        checked={selectionState(selectable, selected)}
        disabled={selectable.length === 0}
        onCheckedChange={() => onToggle(selectable)}
        className="phone:hit-area"
        aria-label={t("conversation.import.selectPlace", "Select all in {{place}}", {
          place: name,
        })}
      />
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <h4
        className={
          isProject
            ? "shrink-0 text-xs font-semibold"
            : "max-w-[60%] shrink-0 truncate font-mono text-xs font-semibold"
        }
        title={name}
      >
        {name}
      </h4>
      {/* Cut at the start: places share their parent folder, not their name. */}
      <span
        dir="rtl"
        className="min-w-0 flex-1 truncate text-left font-mono text-[11px] text-muted-foreground"
        title={path}
      >
        <bdi dir="ltr">{path}</bdi>
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {group.candidates.length}
      </span>
    </div>
  );
}
