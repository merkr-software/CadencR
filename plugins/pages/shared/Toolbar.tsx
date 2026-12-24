import { useEffect, useRef, useState, type ReactElement } from "react";
import { RefreshCw, Search, UserRound, X } from "lucide-react";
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
  cn,
} from "@cadencr/tab-kit";

import type { StatusFilter, TicketGroup, TicketQuery } from "./ticket";

const ALL_GROUPS = "*";
/** Every search is a request to the tool: wait for a pause in the typing. */
const SEARCH_DELAY_MS = 400;

const STATUSES: { value: StatusFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "done", label: "Done" },
  { value: "all", label: "All" },
];

export function Toolbar({
  query,
  groups,
  groupLabel,
  allGroups,
  refreshing,
  onChange,
  onRefresh,
}: {
  query: TicketQuery;
  groups: TicketGroup[];
  groupLabel: string;
  allGroups: boolean;
  refreshing: boolean;
  onChange: (change: Partial<TicketQuery>) => void;
  onRefresh: () => void;
}): ReactElement {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
      <SearchBox text={query.text} onSearch={(text) => onChange({ text })} />
      <Select
        value={query.groupId ?? ALL_GROUPS}
        onValueChange={(value) => onChange({ groupId: value === ALL_GROUPS ? null : value })}
      >
        <SelectTrigger
          size="sm"
          aria-label={`Filter by ${groupLabel}`}
          className="max-w-56 text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {allGroups && <SelectItem value={ALL_GROUPS}>{`All ${groupLabel}s`}</SelectItem>}
          {groups.map((group) => (
            <SelectItem key={group.id} value={group.id}>
              {group.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Tabs
        value={query.status}
        onValueChange={(value) => {
          const status = STATUSES.find((item) => item.value === value)?.value;
          if (status) onChange({ status });
        }}
      >
        <TabsList aria-label="Filter by status" className="h-8">
          {STATUSES.map(({ value, label }) => (
            <TabsTrigger key={value} value={value} className="px-2.5 text-xs">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Button
        size="sm"
        variant={query.mine ? "secondary" : "ghost"}
        aria-pressed={query.mine}
        className="text-xs"
        onClick={() => onChange({ mine: !query.mine })}
      >
        <UserRound aria-hidden />
        Assigned to me
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        className="ml-auto"
        aria-label="Refresh"
        title="Refresh"
        disabled={refreshing}
        onClick={onRefresh}
      >
        <RefreshCw aria-hidden className={cn(refreshing && "motion-safe:animate-spin")} />
      </Button>
    </div>
  );
}

function SearchBox({
  text,
  onSearch,
}: {
  text: string;
  onSearch: (text: string) => void;
}): ReactElement {
  const [value, setValue] = useState(text);
  const input = useRef<HTMLInputElement>(null);
  const search = useRef(onSearch);
  search.current = onSearch;
  const clean = value.trim();
  useEffect(() => {
    if (clean === text) return;
    const timer = setTimeout(() => search.current(clean), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [clean, text]);
  return (
    <div className="relative min-w-48 flex-1 basis-56">
      <Search
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={input}
        type="text"
        role="searchbox"
        aria-label="Search tickets"
        placeholder="Search by key or text"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") search.current(clean);
          if (event.key === "Escape" && value) setValue("");
        }}
        className="h-8 pr-8 pl-8 text-xs"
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
