import { translateUi } from "@/shared/ui-i18n";
import { z } from "zod";
import type { Feature, Project } from "@/api/generated";
import type { UnifiedAgentsSortOrder } from "@/components/UnifiedAgentsFilterState";
import {
  parseUnifiedAgentsFilterText,
  tokenizeFilterText,
} from "@/components/UnifiedAgentsFilterLanguage";
import {
  isTruthyFilterValue,
  normalizeFilterValue,
  splitFilterValues,
} from "@/components/unified-agents-filter-values";
import { parseJsonSetting } from "@/lib/json-setting";
import {
  groupConversations,
  lastActivityOf,
  newestFirst,
  sortConversations,
  type ConversationSort,
  type CrossProjectLens,
  type LensContext,
  type LensGroup,
  type SidebarLens,
} from "@/lib/sidebar-lens";
import {
  filterKeyOf,
  matchesSidebarView,
  parseSidebarViewQuery,
  type SidebarViewFilter,
} from "@/lib/sidebar-view-query";

/** Workspace settings: the saved views (JSON) and the id of the one shown ("" for none). */
export const SIDEBAR_VIEWS_KEY = "sidebar_views";
export const SIDEBAR_ACTIVE_VIEW_KEY = "sidebar_active_view";

/**
 * A view saved without `version` predates the boolean syntax (`OR`, `-`,
 * parentheses): reading it rewrites its query to keep what it matched.
 */
const viewSchema = z
  .object({
    id: z.string().min(1),
    name: z.string(),
    query: z.string(),
    version: z.literal(2).optional(),
  })
  .transform(({ version, ...view }) => ({
    ...view,
    query: version === 2 ? view.query : migrateLegacyQuery(view.query),
    version: 2 as const,
  }));

/**
 * Before the boolean syntax, a repeated key kept its last value (every
 * `/sort:` and `/last:` was read, the last valid one winning), any
 * `/worktree:` value but yes meant no, and every other word joined one title
 * phrase, operators included. Parentheses inside a value were literal.
 */
function migrateLegacyQuery(query: string): string {
  const keys = new Map<string, string>();
  const sorts: string[] = [];
  const lasts: string[] = [];
  const words: string[] = [];
  for (const { text } of tokenizeFilterText(query)) {
    const key = filterKeyOf(text);
    if (key === "sort") sorts.push(quoteParentheses(text));
    else if (key === "last") lasts.push(text);
    else if (key !== null) {
      keys.delete(key);
      keys.set(key, key === "worktree" ? legacyWorktree(text) : quoteParentheses(text));
    } else if (!text.endsWith(":")) words.push(text.replace(/["“”]/g, ""));
  }
  const last = parseUnifiedAgentsFilterText(lasts.join(" "), []);
  const window = last.mode === "recent" ? [`/last:${last.freshMinutes}`] : [];
  const phrase = words.filter(Boolean).join(" ");
  return [...keys.values(), ...window, ...sorts, ...(phrase ? [`"${phrase}"`] : [])].join(" ");
}

function legacyWorktree(token: string): string {
  const value = token.slice(token.indexOf(":") + 1);
  const first = splitFilterValues(value)
    .map((part) => normalizeFilterValue(part).toLowerCase())
    .find(Boolean);
  return isTruthyFilterValue(value) || first === "yes" ? "/worktree:yes" : "/worktree:no";
}

function quoteParentheses(token: string): string {
  if (!/[()]/.test(token)) return token;
  const colon = token.indexOf(":");
  const quoted = splitFilterValues(token.slice(colon + 1)).map(
    (value) => `"${normalizeFilterValue(value)}"`,
  );
  return `${token.slice(0, colon + 1)}${quoted.join("|")}`;
}

/** A saved sidebar view: a name and a query in the Agents grid filter language. */
export type SidebarView = z.infer<typeof viewSchema>;

export function parseSidebarViews(raw: string | null | undefined): {
  views: SidebarView[];
  error: string | null;
} {
  const parsed = parseJsonSetting(
    raw,
    z.array(viewSchema),
    translateUi("sidebar.views.invalidList", "expected a list of {id, name, query}"),
  );
  return { views: parsed.value ?? [], error: parsed.error };
}

function sortForView(
  features: Feature[],
  order: UnifiedAgentsSortOrder | null,
): readonly Feature[] {
  if (order === null) return features;
  const newest = newestFirst(order.startsWith("created") ? (f) => f.created_at : lastActivityOf);
  return features.sort(order.endsWith("_asc") ? (a, b) => newest(b, a) : newest);
}

/** The conversations a view shows, in its `/sort:` order (else the given one). */
export function applySidebarView(
  features: readonly Feature[],
  filter: SidebarViewFilter,
  context: LensContext,
): readonly Feature[] {
  return sortForView(
    features.filter((feature) => matchesSidebarView(feature, filter, context)),
    filter.sortOrder,
  );
}

/** What the sidebar lists below its blocks: the project tree, a cross-project lens, or a view. */
export type SidebarListMode =
  | { kind: "tree" }
  | { kind: "lens"; lens: CrossProjectLens }
  | { kind: "view"; view: SidebarView };

export function sidebarListMode(lens: SidebarLens, view: SidebarView | null): SidebarListMode {
  if (view) return { kind: "view", view };
  return lens === "project" ? { kind: "tree" } : { kind: "lens", lens };
}

/** Whether a cross-project list names its groups: a view and the flat lens are one unnamed list. */
export function showsGroupHeaders(mode: SidebarListMode): boolean {
  return mode.kind === "lens" && mode.lens !== "flat";
}

/**
 * The groups a cross-project list shows. A lens leaves pinned conversations to
 * the Pinned block, as the tree does; a view's query decides for itself.
 */
export function buildSidebarGroups(
  features: readonly Feature[],
  mode: Exclude<SidebarListMode, { kind: "tree" }>,
  sort: ConversationSort,
  manualOrder: readonly number[],
  projects: readonly Project[],
  context: LensContext,
): readonly LensGroup[] {
  if (mode.kind === "view") {
    const filter = parseSidebarViewQuery(mode.view.query, projects);
    const shown = applySidebarView(sortConversations(features, sort, manualOrder), filter, context);
    return [{ key: `view:${mode.view.id}`, lens: "flat", value: null, features: shown }];
  }
  const unpinned = features.filter((feature) => !feature.is_pinned);
  return groupConversations(sortConversations(unpinned, sort, manualOrder), mode.lens, context);
}

/**
 * Whether dragging can reorder a cross-project list's rows: a view with its
 * own `/sort:` keeps that order, so a drop there would change nothing visible.
 */
export function isSidebarListReorderable(
  mode: Exclude<SidebarListMode, { kind: "tree" }>,
  projects: readonly Project[],
): boolean {
  return (
    mode.kind !== "view" || parseSidebarViewQuery(mode.view.query, projects).sortOrder === null
  );
}
