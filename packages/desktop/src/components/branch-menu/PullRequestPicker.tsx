import { useCallback, useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import { Loader2Icon } from "lucide-react";

import { useListOpenPrs, type OpenPr } from "@/api/generated";
import { useInPhoneSheet } from "@/components/PhoneSheet";
import {
  useFilteredVirtualList,
  type FilteredVirtualListRowContext,
} from "@/hooks/useFilteredVirtualList";
import { useUiTranslation } from "@/lib/i18n/ui";
import { isSameRepoLink, namedPr, type NamedPr } from "@/lib/pr-link";
import { threadPrs } from "@/lib/thread-prs";
import { selectPrStatus, usePrStatusStore } from "@/stores/usePrStatusStore";
import { phoneBranchListHeight } from "./BranchList";
import { BRANCH_PICKER_CLASS, BranchSearchField } from "./BranchPickerParts";
import {
  AttachByNumber,
  NoPullRequest,
  PullRequestListFailure,
  PullRequestOption,
} from "./PullRequestPickerParts";
import { useAttachPullRequest } from "./use-attach-pull-request";

const OPEN_PRS_STALE_MS = 30_000;
const NO_PRS: OpenPr[] = [];

const searchedText = (pr: OpenPr): string => `#${pr.number} ${pr.title} ${pr.source_branch}`;

/** `#12` is not `#120`, and a link of another repository is none of these. */
function isNamed(pr: OpenPr, { number, url }: NamedPr): boolean {
  return pr.number === number && (url === null || isSameRepoLink(pr.url, url));
}

/**
 * The one named comes first, so Enter cannot attach another whose number merely
 * starts the same. A bare number is still searched in titles and branches.
 */
function namedFirst(prs: OpenPr[], named: NamedPr): OpenPr[] {
  const exact = prs.filter((pr) => isNamed(pr, named));
  if (named.explicit) return exact;
  const digits = String(named.number);
  return [
    ...exact,
    ...prs.filter((pr) => !isNamed(pr, named) && searchedText(pr).includes(digits)),
  ];
}

function usePrSearch(all: OpenPr[]) {
  const [query, setQuery] = useState("");
  const [inRows, setInRows] = useState(false);
  const named = useMemo(() => namedPr(query), [query]);
  const prs = useMemo(() => (named ? namedFirst(all, named) : all), [all, named]);
  const unlisted = named && !prs.some((pr) => isNamed(pr, named)) ? named : null;
  return {
    query,
    onQueryChange: useCallback((next: string): void => {
      setQuery(next);
      setInRows(false);
    }, []),
    named,
    prs,
    unlisted,
    /** What Enter takes over the rows, until the arrows go down to them. */
    enterTakes: inRows ? null : unlisted,
    enterRows: useCallback(() => setInRows(true), []),
  };
}

/**
 * The repository's open proposals, to attach one to the conversation: its
 * branch is linked and its health followed from then on. One the list does not
 * have (closed, or past the forge's first page) is attached by its number or
 * its link.
 */
export function PullRequestPicker({
  featureId,
  onAttached,
}: {
  featureId: number;
  onAttached: () => void;
}): ReactElement {
  const { t } = useUiTranslation();
  const inSheet = useInPhoneSheet();
  const open = useListOpenPrs(
    { feature_id: featureId },
    { query: { staleTime: OPEN_PRS_STALE_MS, retry: false } },
  );
  const prStatus = usePrStatusStore(selectPrStatus(featureId));
  const attached = useMemo(
    () => new Set(threadPrs(prStatus).map((entry) => entry.pr.number)),
    [prStatus],
  );
  const { attach, pending } = useAttachPullRequest(featureId, onAttached);
  const { query, onQueryChange, named, prs, unlisted, enterTakes, enterRows } = usePrSearch(
    open.data ?? NO_PRS,
  );

  const pick = useCallback(
    (pr: OpenPr): void => {
      if (pending === null && !attached.has(pr.number)) void attach(pr.number, null);
    },
    [attach, attached, pending],
  );
  const renderRow = useCallback(
    ({ item, isActive }: FilteredVirtualListRowContext<OpenPr>) => (
      <PullRequestOption
        pr={item}
        isActive={isActive && enterTakes === null}
        attached={attached.has(item.number)}
        pending={pending === item.number}
        disabled={pending !== null}
        onSelect={() => pick(item)}
      />
    ),
    [enterTakes, attached, pending, pick],
  );
  const { list, onKeyDown } = useFilteredVirtualList({
    items: prs,
    query: named ? "" : query,
    getLabel: searchedText,
    onPick: pick,
    renderRow,
    height: inSheet ? phoneBranchListHeight((open.data ?? NO_PRS).length) : 300,
    rowHeight: inSheet ? undefined : 46,
    emptyState: unlisted ? undefined : <NoPullRequest searched={query.trim() !== ""} />,
  });
  const onSearchKeyDown = (event: KeyboardEvent): void => {
    if (enterTakes && event.key === "Enter") {
      event.preventDefault();
      if (pending === null) void attach(enterTakes.number, enterTakes.url);
      return;
    }
    if (enterTakes && event.key === "ArrowDown" && prs.length > 0) {
      event.preventDefault();
      enterRows();
      return;
    }
    onKeyDown(event);
  };

  return (
    <div className={BRANCH_PICKER_CLASS}>
      <BranchSearchField
        placeholder={t("workspace.git.pullRequestPicker.search", "Title, branch, number or link…")}
        value={query}
        onChange={onQueryChange}
        onKeyDown={onSearchKeyDown}
      />
      {unlisted && !open.isPending && (
        <AttachByNumber
          number={unlisted.number}
          isActive={enterTakes !== null}
          pending={pending === unlisted.number}
          disabled={pending !== null}
          onSelect={() => void attach(unlisted.number, unlisted.url)}
        />
      )}
      {open.isPending ? (
        <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" />
          {t("common.loading", "Loading…")}
        </p>
      ) : open.isError ? (
        <PullRequestListFailure error={open.error} onRetry={() => void open.refetch()} />
      ) : (
        list
      )}
    </div>
  );
}
