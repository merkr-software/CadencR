import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { FolderGit2 } from "lucide-react";
import { useCadencr } from "@cadencr/tab-sdk/react";
import { Button, EmptyState, cn } from "@cadencr/tab-kit";

import { useConversations } from "@/agents/conversations";
import { IssueList, issueId } from "@/issues/IssueList";
import { IssuePage } from "@/issues/IssuePage";
import { useAllIssues, useIssues, type ListedIssue } from "@/issues/queries";
import { asPageError } from "@/lib/errors";
import { morph } from "@/lib/morph";
import { OpenReference, referenceOf, type Reference } from "@/lib/references";
import { useRepositories, type Repository } from "@/lib/repositories";
import { useView } from "@/lib/useView";
import { inOrder, PullList, pullId } from "@/pulls/PullList";
import { loadPullPage, PullPage } from "@/pulls/LazyPullPage";
import { useInbox, usePulls, type ListedPull } from "@/pulls/queries";
import { groupOf } from "@/pulls/status";
import { ReferencePage } from "@/ReferencePage";
import type { Neighbors } from "@/ui/DetailBar";
import { Failure } from "@/ui/Failure";
import { RowsSkeleton } from "@/ui/rows";
import { Toolbar } from "@/ui/Toolbar";

const NONE: Repository[] = [];

/** The page: two lists, and what is opened from them. */
export function App(): ReactElement {
  const queries = useQueryClient();
  const read = useRepositories();
  const repositories = read.data ?? NONE;
  if (read.error && repositories.length === 0)
    return <Failure error={asPageError(read.error)} onRetry={() => void read.refetch()} />;
  if (read.isPending)
    return (
      <div className="mx-auto w-full max-w-6xl p-6">
        <RowsSkeleton label="Loading your repositories" />
      </div>
    );
  if (repositories.length === 0)
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState
          icon={<FolderGit2 aria-hidden />}
          title="No GitHub repository yet"
          description="Add a project that has one to CadencR: its pull requests and issues show here."
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => void queries.invalidateQueries({ queryKey: ["repositories"] })}
            >
              Look again
            </Button>
          }
        />
      </div>
    );
  return <Lists repositories={repositories} />;
}

type Listed = { kind: "pull"; item: ListedPull } | { kind: "issue"; item: ListedIssue };
type Opened = Listed | { kind: "reference"; item: Reference };

const idOf = (opened: Opened): string =>
  opened.kind === "pull"
    ? pullId(opened.item)
    : opened.kind === "issue"
      ? issueId(opened.item)
      : `reference ${opened.item.repository.url} ${opened.item.number}`;

function Lists({ repositories }: { repositories: Repository[] }): ReactElement {
  const queries = useQueryClient();
  const state = useView(repositories);
  const { view, repository, search } = state;
  const conversations = useConversations(repositories);
  const pullsShown = view.tab === "pulls";
  const inbox = useInbox(repositories);
  const pullsOfOne = usePulls(pullsShown ? repository : null, view.pulls, search);
  const pulls = repository ? pullsOfOne : inbox;
  const issueQuery = useMemo(
    () => ({ state: view.issues, search, mine: view.mine }),
    [search, view.issues, view.mine],
  );
  const issuesOfOne = useIssues(pullsShown ? null : repository, issueQuery);
  const issuesOfAll = useAllIssues(pullsShown || repository ? NONE : repositories, issueQuery);
  const issues = repository ? issuesOfOne : issuesOfAll;
  const list = pullsShown ? pulls : issues;
  const waiting = inbox.items.filter(({ pull }) => groupOf(pull) === "waiting").length;
  useBadge(inbox.loading || inbox.error ? null : waiting);

  useEffect(() => {
    // Ready before one is opened. Should it fail, opening one says why.
    if (!list.loading) loadPullPage().catch(console.error);
  }, [list.loading]);

  const { opened, lastOpened, open, follow, back } = useOpened();
  const order: Listed[] = pullsShown
    ? (view.pulls === "open" && !search ? inOrder(pulls.items) : pulls.items).map((item) => ({
        kind: "pull",
        item,
      }))
    : issues.items.map((item) => ({ kind: "issue", item }));
  const index = opened ? order.findIndex((one) => idOf(one) === idOf(opened)) : -1;
  const to = (target: Listed | undefined): (() => void) | null =>
    index >= 0 && target ? () => open(target) : null;
  const neighbors: Neighbors = {
    onBack: back,
    onPrevious: to(order[index - 1]),
    onNext: to(order[index + 1]),
  };
  const openReference = useCallback(
    (url: string) => {
      const reference = referenceOf(url, repositories);
      if (reference) follow(reference);
      return reference !== null;
    },
    [follow, repositories],
  );
  return (
    <OpenReference value={openReference}>
      {/* Kept while one is open, with its scroll: coming back is instant. */}
      <div className={cn("@container flex h-full flex-col", opened && "hidden")}>
        <Toolbar
          state={state}
          repositories={repositories}
          waiting={waiting}
          onScreen={!opened}
          refreshing={list.refreshing}
          onRefresh={() => {
            list.refresh();
            conversations.refresh();
            void queries.invalidateQueries({ queryKey: ["repositories"] });
          }}
        />
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-6xl px-6 pt-5 pb-16">
            {state.loading ? (
              <RowsSkeleton label="Loading" />
            ) : pullsShown ? (
              <PullList
                list={pulls}
                repository={repository?.name ?? null}
                filtered={search !== ""}
                open={!repository || view.pulls === "open"}
                conversations={conversations}
                lastOpened={lastOpened}
                onOpen={(item) => open({ kind: "pull", item })}
              />
            ) : (
              <IssueList
                list={issues}
                everywhere={!repository}
                narrowed={search !== "" || view.mine}
                conversations={conversations}
                lastOpened={lastOpened}
                onOpen={(item) => open({ kind: "issue", item })}
              />
            )}
          </div>
        </div>
      </div>
      {opened && (
        <Landing key={idOf(opened)}>
          <OpenedPage opened={opened} conversations={conversations} neighbors={neighbors} />
        </Landing>
      )}
    </OpenReference>
  );
}

/** The keyboard follows to what was opened: the row it was on is gone. */
function Landing({ children }: { children: ReactElement }): ReactElement {
  const place = useRef<HTMLDivElement>(null);
  useEffect(() => place.current?.focus({ preventScroll: true }), []);
  return (
    <div ref={place} tabIndex={-1} className="h-full outline-none">
      {children}
    </div>
  );
}

function OpenedPage({
  opened,
  conversations,
  neighbors,
}: {
  opened: Opened;
  conversations: ReturnType<typeof useConversations>;
  neighbors: Neighbors;
}): ReactElement {
  if (opened.kind === "reference")
    return (
      <ReferencePage reference={opened.item} conversations={conversations} neighbors={neighbors} />
    );
  const { repository } = opened.item;
  return opened.kind === "pull" ? (
    <PullPage
      item={opened.item}
      conversations={conversations.of("pull", repository, opened.item.pull.number)}
      neighbors={neighbors}
    />
  ) : (
    <IssuePage
      item={opened.item}
      conversations={conversations.of("issue", repository, opened.item.issue.number)}
      neighbors={neighbors}
    />
  );
}

function useOpened(): {
  opened: Opened | null;
  /** The row whose title travels to the opened page, and back. */
  lastOpened: string | null;
  open: (next: Listed) => void;
  /** From a text to what it names; `back` returns to the text. */
  follow: (reference: Reference) => void;
  back: () => void;
} {
  const [path, setPath] = useState<Opened[]>([]);
  const opened = path.at(-1) ?? null;
  const [lastOpened, setLastOpened] = useState<string | null>(null);
  const isList = opened === null;
  useEffect(() => {
    // Back where it was opened from; on the first visit there is no such row.
    if (isList) document.querySelector<HTMLElement>("[data-last]")?.focus({ preventScroll: true });
  }, [isList]);
  return {
    opened,
    lastOpened,
    open: (next) => {
      // The row must carry the name before the picture of the list is taken.
      flushSync(() => setLastOpened(idOf(next)));
      if (opened) setPath([next]);
      else morph(() => setPath([next]));
    },
    follow: useCallback(
      (item) => setPath((before) => [...before, { kind: "reference", item }]),
      [],
    ),
    back: () => morph(() => setPath((before) => before.slice(0, -1))),
  };
}

/** The sidebar counter: the reviews that wait for the user. `null` while that is not known. */
function useBadge(waiting: number | null): void {
  const client = useCadencr();
  useEffect(() => {
    if (waiting === null) return;
    const text = waiting === 0 ? null : waiting > 99 ? "99+" : String(waiting);
    // Only a hint beside the page's name: the page itself says the same.
    client.ui.setBadge(text).catch(console.error);
  }, [client, waiting]);
}
