// Relative: the build config loads this file too, without the `@` alias.
import { isRecord } from "../generative-ui/json-safety";

/**
 * The Lucide icons the `/cadencr:visualize` skill lists for HTML visuals
 * (`<i data-icon="name">`, `window.cadencr.icon("name")` or a diagram node's
 * `icon: "name"`): a curated set for engineering visuals. Agents also write
 * other Lucide names, current or former (`layout`), and those draw too. Only
 * the icons a visual's source names in one of those forms travel inside its
 * document; their shapes load lazily (`visual-assets.ts`): the small
 * `visual-icon-data.ts` for this list, all of Lucide only for another name.
 */
export const VISUAL_ICON_NAMES = [
  // Git and code
  "git-branch",
  "git-commit-horizontal",
  "git-merge",
  "git-pull-request",
  "git-compare",
  "git-fork",
  "tag",
  "code",
  "braces",
  "terminal",
  "bug",
  "test-tube",
  "flask-conical",
  "package",
  "puzzle",
  "blocks",
  // Files
  "file",
  "file-text",
  "file-code",
  "file-plus",
  "file-minus",
  "file-diff",
  "file-check",
  "files",
  "folder",
  "folder-open",
  "folder-tree",
  // Status and alerts
  "check",
  "check-check",
  "circle-check",
  "circle-x",
  "circle-alert",
  "circle-dot",
  "circle-dashed",
  "circle",
  "x",
  "triangle-alert",
  "info",
  "ban",
  "loader-circle",
  "flag",
  "bell",
  "flame",
  "zap",
  "shield",
  "shield-check",
  // Time
  "clock",
  "hourglass",
  "timer",
  "history",
  "calendar",
  "milestone",
  // People
  "user",
  "users",
  "bot",
  // Arrows and flow
  "arrow-right",
  "arrow-left",
  "arrow-up",
  "arrow-down",
  "arrow-up-right",
  "arrow-down-right",
  "arrow-right-left",
  "chevron-right",
  "chevron-down",
  "trending-up",
  "trending-down",
  "repeat",
  "refresh-cw",
  "rotate-ccw",
  "split",
  "merge",
  "workflow",
  "route",
  // Infrastructure
  "server",
  "database",
  "cloud",
  "cpu",
  "hard-drive",
  "memory-stick",
  "network",
  "globe",
  "lock",
  "lock-open",
  "key-round",
  "container",
  "box",
  "layers",
  "plug",
  "webhook",
  "monitor",
  "smartphone",
  // Charts and measures
  "chart-column",
  "chart-line",
  "chart-pie",
  "activity",
  "gauge",
  "percent",
  "target",
  "trophy",
  "dollar-sign",
  // Work and tools
  "search",
  "filter",
  "settings",
  "sliders-horizontal",
  "wrench",
  "hammer",
  "rocket",
  "sparkles",
  "lightbulb",
  "eye",
  "link",
  "external-link",
  "list",
  "list-checks",
  "list-todo",
  "kanban",
  "layout-dashboard",
  "message-square",
  "book-open",
  "star",
  "trash-2",
  "pencil",
  "plus",
  "minus",
  "copy",
  "download",
  "upload",
  "play",
  "pause",
] as const;

export type VisualIconName = (typeof VISUAL_ICON_NAMES)[number];

/** One shape of an icon: an SVG element name and its attributes. */
export type VisualIconShape = readonly [tag: string, attributes: Readonly<Record<string, string>>];

/** Icon shapes by name; a name missing from the table draws nothing. */
export type VisualIconTable = Partial<Record<string, readonly VisualIconShape[]>>;

/**
 * The documented ways to name an icon: `data-icon="name"` (either quote, or
 * none, as HTML allows), `icon("name")` and `icon: "name"` (a diagram spec,
 * key quoted or not). Names are matched as written: they are lowercase
 * kebab-case, and the frame looks them up case-sensitively.
 */
const ICON_REFERENCES = [
  /\bdata-icon\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g,
  /\bicon\(\s*(?:"([^"]*)"|'([^']*)')\s*\)/g,
  /\bicon["']?\s*:\s*(?:"([^"]*)"|'([^']*)')/g,
];

/** Lucide's naming: what is not written this way (`${name}`) names no icon. */
const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The icon names `source` writes in a documented form, listed or not. A name
 * built at run time is not seen: the frame reports it as an unknown icon.
 */
export function referencedIcons(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of ICON_REFERENCES) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1] ?? match[2] ?? match[3];
      if (name !== undefined && ICON_NAME.test(name)) found.add(name);
    }
  }
  return [...found];
}

const LISTED_ICONS: ReadonlySet<string> = new Set(VISUAL_ICON_NAMES);

/** Whether `name` is in the skill's list (`VISUAL_ICON_NAMES`). */
export function isListedIcon(name: string): boolean {
  return LISTED_ICONS.has(name);
}

/** The shapes of `names` from `table`: what a visual's document carries. */
export function pickIcons(names: readonly string[], table: VisualIconTable): VisualIconTable {
  const picked: VisualIconTable = {};
  for (const name of names) {
    // Names come from the visual: `constructor` must not reach the prototype.
    const shapes = Object.hasOwn(table, name) ? table[name] : undefined;
    if (shapes) picked[name] = shapes;
  }
  return picked;
}

/** One Lucide node as a shape; `null` for a node of any other form. */
function shapeOf(node: unknown): VisualIconShape | null {
  if (!Array.isArray(node) || typeof node[0] !== "string" || !isRecord(node[1])) return null;
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(node[1])) {
    // `key` is React's list key, not an SVG attribute.
    if (name === "key") continue;
    if (typeof value === "string" || typeof value === "number") attributes[name] = String(value);
  }
  return [node[0], attributes];
}

/**
 * The shapes of a Lucide icon module (`lucide-react/icons/<name>`), read from
 * the `__iconData` it exports beside its component; `null` when the module
 * does not have that form (a Lucide release changed it).
 */
export function lucideIconShapes(module: unknown): VisualIconShape[] | null {
  if (!isRecord(module) || !isRecord(module.__iconData)) return null;
  const nodes = module.__iconData.node;
  if (!Array.isArray(nodes)) return null;
  const shapes = nodes.map(shapeOf);
  if (shapes.length === 0 || shapes.some((shape) => shape === null)) return null;
  return shapes.filter((shape): shape is VisualIconShape => shape !== null);
}

/** A table from Lucide icon modules by name; names whose module is unreadable are left out. */
export function iconTableFromModules(modules: Readonly<Record<string, unknown>>): VisualIconTable {
  const table: VisualIconTable = {};
  for (const [name, module] of Object.entries(modules)) {
    const shapes = lucideIconShapes(module);
    if (shapes) table[name] = shapes;
  }
  return table;
}
