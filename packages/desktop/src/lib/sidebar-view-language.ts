import type { Project } from "@/api/generated";

/**
 * The language of the saved views: free text and `/key:value` tokens. This
 * parser reads the keys about activity, projects, titles, pins and order;
 * `sidebar-views.ts` adds the sidebar's own.
 */

const VIEW_KEYS = ["last", "project", "sort", "exclude", "pin"] as const;
type ViewKey = (typeof VIEW_KEYS)[number];

export type ViewSortOrder =
  | "attention"
  | "created_desc"
  | "created_asc"
  | "activity_desc"
  | "activity_asc";

export interface ParsedViewText {
  /** Active within this many minutes; null for any time. */
  freshMinutes: number | null;
  projectIds: number[];
  excludedTitles: string[];
  pinnedOnly: boolean;
  text: string;
  /** null when the text sets none. */
  sortOrder: ViewSortOrder | null;
}

interface ViewTokenPair {
  key: ViewKey;
  value: string;
}

export function parseViewText(text: string, projects: readonly Project[]): ParsedViewText {
  const parsed: ParsedViewText = {
    freshMinutes: null,
    projectIds: [],
    excludedTitles: [],
    pinnedOnly: false,
    text: "",
    sortOrder: null,
  };
  const words: string[] = [];
  for (const token of tokenizeViewText(text)) {
    const pair = pairOf(token);
    if (pair) applyPair(parsed, pair, projects);
    else if (!token.endsWith(":")) words.push(token);
  }
  parsed.text = words.join(" ");
  return parsed;
}

/** Split on spaces, keeping quoted segments whole. */
export function tokenizeViewText(text: string): string[] {
  const tokens: string[] = [];
  let quote: string | null = null;
  let current = "";
  for (const char of text) {
    if (/\s/.test(char) && quote === null) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    if (isQuote(char)) quote = quote === null ? char : quote === char ? null : quote;
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}

function pairOf(token: string): ViewTokenPair | null {
  const match = /^\/([^:]+):(.*)$/s.exec(token);
  const name = match?.[1]?.toLowerCase();
  const key = VIEW_KEYS.find((candidate) => candidate === name);
  return key && match ? { key, value: match[2] ?? "" } : null;
}

/** A value that means nothing leaves the filter as it was. */
function applyPair(
  parsed: ParsedViewText,
  { key, value }: ViewTokenPair,
  projects: readonly Project[],
): void {
  if (key === "project") {
    parsed.projectIds = resolveProjects(value, projects);
    return;
  }
  if (key === "exclude") {
    parsed.excludedTitles = uniqueTitles(splitViewValues(value).map(normalizeViewValue));
    return;
  }
  const first = normalizeViewValue(splitViewValues(value)[0] ?? "").toLowerCase();
  if (key === "pin") parsed.pinnedOnly = isTruthyViewValue(first);
  else if (key === "sort") parsed.sortOrder = parseSort(first) ?? parsed.sortOrder;
  else if (first === "all") parsed.freshMinutes = null;
  else parsed.freshMinutes = parseMinutes(first) ?? parsed.freshMinutes;
}

function parseMinutes(value: string): number | null {
  const match = /^(\d+)(m|min|minute|minutes|h|hour|hours)?$/.exec(value);
  if (!match) return null;
  const amount = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isFinite(amount) || amount < 1) return null;
  return amount * (match[2]?.startsWith("h") ? 60 : 1);
}

function parseSort(value: string): ViewSortOrder | null {
  const ascending = value.startsWith("-");
  const name = ascending ? value.slice(1) : value;
  if (["attention", "status", "urgent"].includes(name)) return "attention";
  if (["created", "creation", "date"].includes(name)) {
    return ascending ? "created_asc" : "created_desc";
  }
  if (["message", "activity", "last", "recent"].includes(name)) {
    return ascending ? "activity_asc" : "activity_desc";
  }
  return null;
}

/** By name first, then by id. */
function resolveProjects(value: string, projects: readonly Project[]): number[] {
  const ids = splitViewValues(value).flatMap((part) => {
    const name = normalizeViewValue(part).toLowerCase();
    if (!name || name === "all") return [];
    const found =
      projects.find((project) => project.name.toLowerCase() === name) ??
      projects.find((project) => project.id === Number.parseInt(name, 10));
    return found ? [found.id] : [];
  });
  return [...new Set(ids)];
}

/** Compared without case, kept as first written. */
function uniqueTitles(titles: readonly string[]): string[] {
  const byKey = new Map<string, string>();
  for (const title of titles) {
    const key = title.toLowerCase();
    if (title && !byKey.has(key)) byKey.set(key, title);
  }
  return [...byKey.values()];
}

/** Split a value on its top-level `|`, keeping quoted segments whole. */
export function splitViewValues(value: string): string[] {
  const values: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of value) {
    if (char === "|" && quote === null) {
      values.push(current);
      current = "";
      continue;
    }
    if (isQuote(char)) quote = quote === null ? char : quote === char ? null : quote;
    current += char;
  }
  values.push(current);
  return values;
}

export function normalizeViewValue(value: string): string {
  return value.trim().replace(/^["“”]|["“”]$/g, "");
}

export function quoteViewValue(value: string): string {
  return /[\s|:"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}

/** An empty value (a bare `/pin:`) counts as true, so the key is easy to type. */
export function isTruthyViewValue(value: string): boolean {
  return ["", "true", "1"].includes(normalizeViewValue(value).toLowerCase());
}

function isQuote(char: string): boolean {
  return char === '"' || char === "“" || char === "”";
}
