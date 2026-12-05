import { useMemo, useState, type ReactElement } from "react";
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon, SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import type { UiComponentArgs, UiProps } from "@/components/generative-ui/ui-interaction";
import { useUiTranslation } from "@/lib/i18n/ui";
import { cn } from "@/lib/utils";

type Row = UiProps<"Table">["rows"][number];
type Cell = Row[string];
interface Sort {
  key: string;
  direction: "asc" | "desc";
}

const ALIGN = { left: "text-left", center: "text-center", right: "text-right" } as const;

function compareCells(a: Cell | undefined, b: Cell | undefined): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** A row's own cell: a column named `constructor` reads nothing inherited. */
function cellOf(row: Row, key: string): Cell | undefined {
  return Object.hasOwn(row, key) ? row[key] : undefined;
}

function cellText(cell: Cell | undefined): string {
  if (cell === null || cell === undefined) return "";
  return String(cell);
}

function useVisibleRows(rows: readonly Row[], query: string, sort: Sort | null): Row[] {
  return useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const filtered = needle
      ? rows.filter((row) =>
          Object.values(row).some((cell) => cellText(cell).toLocaleLowerCase().includes(needle)),
        )
      : [...rows];
    if (sort) {
      const sign = sort.direction === "asc" ? 1 : -1;
      filtered.sort((a, b) => sign * compareCells(cellOf(a, sort.key), cellOf(b, sort.key)));
    }
    return filtered;
  }, [rows, query, sort]);
}

function SortGlyph({ active }: { active: Sort["direction"] | null }): ReactElement {
  if (active === "asc") return <ArrowUpIcon className="size-3" aria-hidden />;
  if (active === "desc") return <ArrowDownIcon className="size-3" aria-hidden />;
  return <ChevronsUpDownIcon className="size-3 opacity-40" aria-hidden />;
}

/** A sortable, filterable table; filtering and sorting stay inside the widget. */
export function UiTable({ props }: UiComponentArgs<"Table">): ReactElement {
  const { t } = useUiTranslation();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const rows = useVisibleRows(props.rows, query, sort);
  const toggleSort = (key: string): void =>
    setSort((current) =>
      current?.key !== key
        ? { key, direction: "asc" }
        : current.direction === "asc"
          ? { key, direction: "desc" }
          : null,
    );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {props.filterable && (
        <div className="relative max-w-64">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("conversation.stream.generativeUi.filterRows", "Filter rows")}
            aria-label={t("conversation.stream.generativeUi.filterRows", "Filter rows")}
            className="h-7 pl-7 text-xs"
          />
        </div>
      )}
      <div className="max-h-80 overflow-auto rounded-md border border-border">
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 bg-muted">
            <tr>
              {props.columns.map((column) => {
                const align = ALIGN[column.align ?? "left"];
                const active = sort?.key === column.key ? sort.direction : null;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={
                      active === null ? undefined : active === "asc" ? "ascending" : "descending"
                    }
                    className={cn("border-b border-border px-2 py-1.5 font-semibold", align)}
                  >
                    {props.sortable ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(column.key)}
                        className="inline-flex items-center gap-1 rounded-sm outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-control-focus-ring"
                      >
                        {column.label}
                        <SortGlyph active={active} />
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-b border-border last:border-b-0">
                {props.columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn("px-2 py-1.5 align-top", ALIGN[column.align ?? "left"])}
                  >
                    {cellText(cellOf(row, column.key))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            {props.emptyText ?? t("conversation.stream.generativeUi.noRows", "No rows")}
          </p>
        )}
      </div>
    </div>
  );
}
