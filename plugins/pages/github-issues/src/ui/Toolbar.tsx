import { useEffect, useRef, useState, type ReactElement } from "react";
import { Search, UserRound, X } from "lucide-react";
import type { PluginPageIssuesState, PluginPagePullsState } from "@cadencr/tab-sdk/api";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@cadencr/tab-kit";

import { useKeys } from "@/lib/keys";
import type { Repository } from "@/lib/repositories";
import { useOtherTab } from "@/lib/shortcuts";
import type { Tab, ViewState } from "@/lib/useView";
import { RefreshButton } from "./RefreshButton";

const EVERYWHERE = "*";
/** Every search is a request to GitHub: wait for a pause in the typing. */
const SEARCH_DELAY_MS = 400;

const PULL_STATES: { value: PluginPagePullsState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
];
const ISSUE_STATES: { value: PluginPageIssuesState; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

export function Toolbar({
  state,
  repositories,
  waiting,
  onScreen,
  refreshing,
  onRefresh,
}: {
  state: ViewState;
  repositories: Repository[];
  /** Reviews that wait for the user, everywhere. */
  waiting: number;
  /** Kept behind what is opened, where its keys are not for it. */
  onScreen: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}): ReactElement {
  const { view, setSearch, change } = state;
  const show = (tab: Tab): void => {
    setSearch("");
    change({ tab });
  };
  useOtherTab(() => {
    if (onScreen) show(view.tab === "pulls" ? "issues" : "pulls");
  });
  return (
    <header className="shrink-0">
      <Tabs
        value={view.tab}
        onValueChange={(value) => show(value === "issues" ? "issues" : "pulls")}
      >
        <TabsList aria-label="What to show" className="h-11 px-4">
          <TabsTrigger value="pulls" className="text-[13px]">
            Pull requests
            {waiting > 0 && (
              <span
                aria-label={`${waiting} waiting for you`}
                className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold text-primary-foreground tabular-nums"
              >
                {waiting}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="issues" className="text-[13px]">
            Issues
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2 px-6 pt-5">
        <Filters state={state} repositories={repositories} />
        <span className="ml-auto">
          <RefreshButton onScreen={onScreen} refreshing={refreshing} onRefresh={onRefresh} />
        </span>
      </div>
    </header>
  );
}

/** What the lists are narrowed to. */
function Filters({
  state,
  repositories,
}: {
  state: ViewState;
  repositories: Repository[];
}): ReactElement {
  const { view, repository, search, setSearch, change } = state;
  const pulls = view.tab === "pulls";
  // Merged and closed ones are asked of one repository at a time.
  const states = pulls ? (repository ? PULL_STATES : []) : ISSUE_STATES;
  const current = pulls ? view.pulls : view.issues;
  return (
    <>
      {repositories.length > 1 && (
        <Select
          value={repository?.url ?? EVERYWHERE}
          onValueChange={(value) => change({ repository: value === EVERYWHERE ? null : value })}
        >
          <SelectTrigger size="sm" aria-label="Repository" className="max-w-64 text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={EVERYWHERE}>All repositories</SelectItem>
            {repositories.map(({ url, name }) => (
              <SelectItem key={url} value={url}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {states.length > 0 && (
        <Select
          value={current}
          onValueChange={(value) => {
            const pull = PULL_STATES.find((one) => one.value === value)?.value;
            const issue = ISSUE_STATES.find((one) => one.value === value)?.value;
            if (pulls && pull) change({ pulls: pull });
            if (!pulls && issue) change({ issues: issue });
          }}
        >
          <SelectTrigger size="sm" aria-label="State" className="text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {states.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {!pulls && (
        <Button
          size="sm"
          variant={view.mine ? "secondary" : "ghost"}
          aria-pressed={view.mine}
          className="text-[13px]"
          onClick={() => change({ mine: !view.mine })}
        >
          <UserRound aria-hidden />
          Assigned to me
        </Button>
      )}
      {(!pulls || repository) && (
        <SearchBox
          key={view.tab}
          label={pulls ? "Search pull requests" : "Search issues"}
          text={search}
          onSearch={setSearch}
        />
      )}
    </>
  );
}

function SearchBox({
  label,
  text,
  onSearch,
}: {
  label: string;
  text: string;
  onSearch: (text: string) => void;
}): ReactElement {
  const [value, setValue] = useState(text);
  const input = useRef<HTMLInputElement>(null);
  const clean = value.trim();
  useKeys({ "/": () => input.current?.focus() });
  useEffect(() => {
    if (clean === text) return;
    const timer = setTimeout(() => onSearch(clean), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [clean, onSearch, text]);
  return (
    <div className="relative w-72 max-w-full">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={input}
        type="text"
        role="searchbox"
        aria-label={label}
        placeholder="Search by number or text"
        title="Search (/)"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSearch(clean);
          if (event.key === "Escape") {
            if (value) setValue("");
            else event.currentTarget.blur();
          }
        }}
        className="h-8 pr-8 pl-8 text-[13px] md:text-[13px]"
      />
      {value && (
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="Clear the search"
          className="absolute top-1/2 right-1 -translate-y-1/2"
          onClick={() => {
            setValue("");
            input.current?.focus();
          }}
        >
          <X aria-hidden />
        </Button>
      )}
    </div>
  );
}
