/**
 * The Home tab's sections and the two workspace settings that arrange them.
 * The ids and the defaults mirror the Rust validators in
 * `packages/base/src/settings_store/registry/home.rs`.
 */

/** Top to bottom by default: what the agent does, its code, its work, then what surrounds it. */
export const HOME_SECTION_IDS = [
  "status",
  "changes",
  "pull-requests",
  "tasks",
  "agents",
  "objects",
  "branches",
  "resources",
  "ports",
  "plugins",
  "schedules",
  "messages",
] as const;
export type HomeSectionId = (typeof HOME_SECTION_IDS)[number];

/** Reads across the whole tab, above the others: it keeps the first place. */
export const FIRST_SECTION: HomeSectionId = "status";

export const HOME_ORDER_SETTING = "home_section_order";
export const HOME_HIDDEN_SETTING = "home_hidden_sections";

/** The agent's pane is right beside, with the messages in full. */
const HIDDEN_BY_DEFAULT: readonly HomeSectionId[] = ["messages"];

const KNOWN: ReadonlySet<string> = new Set(HOME_SECTION_IDS);

function isSectionId(id: string): id is HomeSectionId {
  return KNOWN.has(id);
}

/** Known ids once each, in stored order. */
function parseIds(raw: string): HomeSectionId[] {
  return [...new Set(raw.split(","))].filter(isSectionId);
}

/**
 * Every section once, in the user's order. One the stored order does not know
 * (it came with an update) goes right after the section it follows by default.
 */
export function parseHomeOrder(raw: string | null | undefined): readonly HomeSectionId[] {
  if (raw == null) return HOME_SECTION_IDS;
  const order = parseIds(raw);
  HOME_SECTION_IDS.forEach((id, index) => {
    if (order.includes(id)) return;
    const before = HOME_SECTION_IDS[index - 1];
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, id);
  });
  return [FIRST_SECTION, ...order.filter((id) => id !== FIRST_SECTION)];
}

export function parseHomeHidden(raw: string | null | undefined): ReadonlySet<HomeSectionId> {
  return new Set(raw == null ? HIDDEN_BY_DEFAULT : parseIds(raw));
}

export function serializeHomeSections(ids: Iterable<HomeSectionId>): string {
  return [...ids].join(",");
}

/** Rough heights, to share the sections between columns of about the same length. */
const WEIGHT: Record<HomeSectionId, number> = {
  status: 0,
  changes: 4,
  "pull-requests": 3,
  tasks: 4,
  agents: 4,
  objects: 4,
  branches: 2,
  resources: 3,
  ports: 1,
  plugins: 1,
  schedules: 1,
  messages: 3,
};

/** `ids` in `count` columns: each goes to the shortest one, so the order still reads row by row. */
export function homeColumns(ids: readonly HomeSectionId[], count: number): HomeSectionId[][] {
  const columns = Array.from({ length: Math.max(1, count) }, () => ({
    ids: [] as HomeSectionId[],
    height: 0,
  }));
  for (const id of ids) {
    const shortest = columns.reduce((best, column) =>
      column.height < best.height ? column : best,
    );
    shortest.ids.push(id);
    shortest.height += WEIGHT[id];
  }
  return columns.map((column) => column.ids);
}
