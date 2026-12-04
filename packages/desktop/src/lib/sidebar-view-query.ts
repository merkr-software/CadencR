import type { Feature, Project } from "@/api/generated";
import {
  parseFilterTokenPair,
  parseUnifiedAgentsFilterText,
} from "@/components/UnifiedAgentsFilterLanguage";
import type { UnifiedAgentsSortOrder } from "@/components/UnifiedAgentsFilterState";
import {
  isQuote,
  isTruthyFilterValue,
  isWhitespace,
  normalizeFilterValue,
  splitFilterValues,
} from "@/components/unified-agents-filter-values";
import { parseUTCDateTime } from "@/lib/date-utils";
import type { AttentionState } from "@/lib/sidebar-attention";
import { lastActivityOf, STATUS_GROUP_ORDER, type LensContext } from "@/lib/sidebar-lens";

/** What a view's filters read from one conversation. */
interface ViewRow {
  state: AttentionState;
  title: string;
  /** Lowercased; "none" when the conversation has no label. */
  label: string;
  provider: string;
  inWorktree: boolean;
  pinned: boolean;
  projectId: number;
  lastActivity: string;
  now: number;
}

type ViewPredicate = (row: ViewRow) => boolean;

export interface SidebarViewFilter {
  /** Null when the query filters nothing. */
  predicate: ViewPredicate | null;
  /** The view's `/sort:`, wherever it stands in the query; null for none. */
  sortOrder: UnifiedAgentsSortOrder | null;
}

interface Cursor {
  tokens: readonly string[];
  index: number;
  projects: Project[];
  sortOrder: UnifiedAgentsSortOrder | null;
}

/**
 * Reads a view's query: the Agents grid's keys plus `/status:`, `/label:`,
 * `/provider:` and `/worktree:`. Filters side by side are ANDed, `OR` joins
 * alternatives, parentheses group, and a leading `-` negates a filter, a word
 * or a group. A filter that names nothing known is ignored, in an OR as
 * elsewhere. Unbalanced parentheses and dangling operators are tolerated.
 */
export function parseSidebarViewQuery(
  query: string,
  projects: readonly Project[],
): SidebarViewFilter {
  const cursor: Cursor = {
    tokens: tokenize(query),
    index: 0,
    projects: [...projects],
    sortOrder: null,
  };
  let predicate = parseOr(cursor);
  // A stray `)` ends a group early: read on as if it were not there.
  while (cursor.index < cursor.tokens.length) {
    cursor.index += 1;
    predicate = combine([predicate, parseOr(cursor)], "every");
  }
  return { predicate, sortOrder: cursor.sortOrder };
}

export function matchesSidebarView(
  feature: Feature,
  filter: SidebarViewFilter,
  context: LensContext,
): boolean {
  if (filter.predicate === null) return true;
  const worktree = context.worktreeOf(feature.id);
  return filter.predicate({
    state: context.stateOf(feature.id),
    title: feature.title.toLowerCase(),
    label: feature.label?.trim().toLowerCase() || "none",
    provider: feature.runtime_provider?.toLowerCase() ?? "",
    inWorktree: worktree !== undefined && !worktree.is_main_worktree,
    pinned: feature.is_pinned,
    projectId: feature.project_id,
    lastActivity: lastActivityOf(feature),
    now: context.now,
  });
}

/** `tokenizeFilterText` that also splits around parentheses outside quotes. */
function tokenize(query: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  const flush = () => {
    if (current) tokens.push(current);
    current = "";
  };
  for (const char of query) {
    if (isQuote(char)) quote = quote === null ? char : quote === char ? null : quote;
    if (quote === null && isWhitespace(char)) flush();
    else if (quote === null && (char === "(" || char === ")")) {
      flush();
      tokens.push(char);
    } else current += char;
  }
  flush();
  return tokens;
}

function parseOr(cursor: Cursor): ViewPredicate | null {
  const branches = [parseAnd(cursor)];
  while (cursor.tokens[cursor.index] === "OR") {
    cursor.index += 1;
    branches.push(parseAnd(cursor));
  }
  return combine(branches, "some");
}

/** The words of one AND group form a single phrase, as in the Agents grid's free text. */
function parseAnd(cursor: Cursor): ViewPredicate | null {
  const terms: (ViewPredicate | null)[] = [];
  const words: string[] = [];
  while (!atGroupEnd(cursor)) {
    const token = cursor.tokens[cursor.index] ?? "";
    if (isWord(token)) {
      cursor.index += 1;
      if (!token.endsWith(":")) words.push(token.toLowerCase());
    } else terms.push(parseUnary(cursor));
  }
  const phrase = words.join(" ");
  if (phrase) terms.push((row) => row.title.includes(phrase));
  return combine(terms, "every");
}

function parseUnary(cursor: Cursor): ViewPredicate | null {
  const token = cursor.tokens[cursor.index] ?? "";
  cursor.index += 1;
  if (token === "(") {
    const group = parseOr(cursor);
    if (cursor.tokens[cursor.index] === ")") cursor.index += 1;
    return group;
  }
  if (token.startsWith("-")) {
    if (token === "-" && atGroupEnd(cursor)) return null;
    const negated = token === "-" ? parseUnary(cursor) : parseTerm(token.slice(1), cursor);
    return negated && ((row) => !negated(row));
  }
  return parseTerm(token, cursor);
}

function atGroupEnd(cursor: Cursor): boolean {
  const token = cursor.tokens[cursor.index];
  return token === undefined || token === ")" || token === "OR";
}

/** A plain word: not an operator, a group, a negation or a known `/key:`. */
function isWord(token: string): boolean {
  return token !== "(" && !token.startsWith("-") && !isFilterKey(token);
}

function isFilterKey(token: string): boolean {
  return parseFilterTokenPair(token) !== null || sidebarPair(token) !== null;
}

function parseTerm(token: string, cursor: Cursor): ViewPredicate | null {
  const sidebar = sidebarPair(token);
  if (sidebar) return sidebarTerm(sidebar.key, sidebar.value);
  const key = parseFilterTokenPair(token)?.key;
  if (key === undefined) {
    const word = token.toLowerCase();
    return (row) => row.title.includes(word);
  }
  const grid = parseUnifiedAgentsFilterText(token, cursor.projects);
  if (key === "sort") cursor.sortOrder = grid.sortOrder;
  if (key === "last" && grid.mode === "recent") {
    const window = grid.freshMinutes * 60_000;
    return (row) =>
      row.state === "working" ||
      row.state === "waiting" ||
      row.now - parseUTCDateTime(row.lastActivity).getTime() <= window;
  }
  if (key === "project" && grid.projectIds.length > 0) {
    return (row) => grid.projectIds.includes(row.projectId);
  }
  if (key === "exclude" && grid.excludedTitles.length > 0) {
    const titles = grid.excludedTitles.map((title) => title.toLowerCase());
    return (row) => !titles.some((title) => row.title.includes(title));
  }
  if (key === "pin" && grid.pinnedOnly) return (row) => row.pinned;
  return null;
}

const SIDEBAR_KEYS = ["status", "label", "provider", "worktree"] as const;
type SidebarKey = (typeof SIDEBAR_KEYS)[number];

function sidebarPair(token: string): { key: SidebarKey; value: string } | null {
  const match = /^\/(\w+):(.*)$/.exec(token);
  const key = match?.[1]?.toLowerCase();
  const found = SIDEBAR_KEYS.find((candidate) => candidate === key);
  return found && match ? { key: found, value: match[2] ?? "" } : null;
}

function sidebarTerm(key: SidebarKey, raw: string): ViewPredicate | null {
  const wanted = values(raw);
  if (key === "worktree") {
    const inWorktree = isTruthyFilterValue(raw) || wanted[0] === "yes";
    return (row) => row.inWorktree === inWorktree;
  }
  if (key === "status") {
    const states = STATUS_GROUP_ORDER.filter((state) => wanted.includes(state));
    return states.length === 0 ? null : (row) => states.includes(row.state);
  }
  if (wanted.length === 0) return null;
  if (key === "label") return (row) => wanted.includes(row.label);
  return (row) => wanted.some((provider) => row.provider.includes(provider));
}

function values(raw: string): string[] {
  return splitFilterValues(raw)
    .map((value) => normalizeFilterValue(value).toLowerCase())
    .filter(Boolean);
}

function combine(
  terms: readonly (ViewPredicate | null)[],
  mode: "every" | "some",
): ViewPredicate | null {
  const kept = terms.filter((term) => term !== null);
  if (kept.length < 2) return kept[0] ?? null;
  return (row) => kept[mode]((term) => term(row));
}
