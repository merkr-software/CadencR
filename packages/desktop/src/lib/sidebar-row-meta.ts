import type {
  AllocatedPort,
  Feature,
  FeatureWorktreeInfo,
  GitStats,
  PrStatusSnapshot,
} from "@/api/generated";
import { rowMachineBadge, type RowMachine, type RowMachineBadge } from "@/lib/row-machine";
import type { PluginIndicators } from "@/lib/plugin-tabs/indicators";
import type { SidebarConfig } from "@/lib/sidebar-config";
import { hasOpenTodos, type RowSummary } from "@/lib/sidebar-row-summary";
import { snapshotError } from "@/lib/thread-prs";

/** The display options a row's details read. */
export function rowMetaOptions(config: SidebarConfig) {
  return {
    branch: config.branch,
    label: config.label,
    diff: config.diff,
    pr: config.pr,
    activity: config.activity,
    ports: config.ports,
    provider: config.provider,
    machine: config.machine,
    todos: config.todos,
    plugins: config.plugins,
  };
}

export type RowMetaOptions = ReturnType<typeof rowMetaOptions>;

export interface RowMetaInput {
  feature: Feature;
  worktree: FeatureWorktreeInfo | undefined;
  prStatus: PrStatusSnapshot | undefined;
  gitStats: GitStats | undefined;
  runningSubagentCount?: number;
  shellCount: number;
  browserCount: number;
  downloadCount: number;
  ports: readonly AllocatedPort[];
  summary?: RowSummary;
  /** What plugins show about the conversation. */
  indicators?: readonly PluginIndicators[];
  /** The machine the conversation runs on; `undefined` is this machine. */
  machine?: RowMachine;
  /** This machine's name, for the rows that run on it; unknown until the mesh says. */
  selfMachineName?: string;
  /** Listed under its machine's group header (the machine lens): `auto` leaves the name to it. */
  underMachineHeader?: boolean;
}

/** Which of a row's details show: the options switched on, and this row's data. */
export interface RowMetaItems {
  /** Running sub-agents: always shown when positive, ahead of every other detail. */
  subagents: number;
  branch: string | null;
  label: string | null;
  /** "Logo + model": the logo keeps its title-line slot, the model reads with the details. */
  model: string | null;
  /** Where it runs, per the "Machine" option. */
  machine: RowMachineBadge | null;
  stats: GitStats | null;
  pr: boolean;
  activity: boolean;
  ports: boolean;
  todos: RowSummary | null;
  indicators: readonly PluginIndicators[];
}

const NO_INDICATORS: readonly PluginIndicators[] = [];

/** Whether the todo progress has something to say: open todos, or why they couldn't load. */
export function hasTodoChip(summary: RowSummary | undefined): summary is RowSummary {
  return summary != null && (summary.error != null || hasOpenTodos(summary.todos));
}

function hasChanges(stats: GitStats): boolean {
  return stats.insertions > 0 || stats.deletions > 0 || (stats.unavailable_line_counts ?? 0) > 0;
}

export function rowMetaItems(show: RowMetaOptions, input: RowMetaInput): RowMetaItems {
  const { feature, prStatus, gitStats } = input;
  return {
    subagents: Math.max(0, input.runningSubagentCount ?? 0),
    branch: (show.branch && input.worktree?.worktree_branch) || null,
    label: show.label === "hidden" ? null : feature.label || null,
    model:
      show.provider === "logo_model" && feature.runtime_provider
        ? feature.model_session?.trim() || "Default"
        : null,
    machine: rowMachineBadge(
      show.machine,
      input.machine,
      input.selfMachineName,
      input.underMachineHeader,
    ),
    stats: show.diff && gitStats != null && hasChanges(gitStats) ? gitStats : null,
    // `FeaturePrIndicator` also renders for an error with no proposal — a forge
    // auth failure must not be the one thing that keeps the details from
    // mounting — unless the forge is not set up yet, which it leaves to the
    // Git tab, or out of reach, which is no news about this conversation. Any branch's proposal counts: one on another branch of the
    // conversation still leads the chip while the current branch has none.
    pr:
      show.pr &&
      (prStatus?.pr != null ||
        (prStatus?.other_prs?.length ?? 0) > 0 ||
        (snapshotError(prStatus) !== null && !prStatus?.setup_required)),
    activity:
      show.activity && (input.shellCount > 0 || input.browserCount > 0 || input.downloadCount > 0),
    ports: show.ports && input.ports.length > 0,
    todos: show.todos && hasTodoChip(input.summary) ? input.summary : null,
    indicators: (show.plugins && input.indicators) || NO_INDICATORS,
  };
}

/** Whether the code details (branch, diff, pull request) have anything to show. */
export function hasCodeItems(items: RowMetaItems): boolean {
  return items.branch != null || items.stats != null || items.pr;
}

/** Whether the activity details (running sub-agents, label, machine, todos, plugins, shells and tabs, ports, model) have anything to show. */
export function hasActivityItems(items: RowMetaItems): boolean {
  return (
    items.subagents > 0 ||
    items.label != null ||
    items.machine != null ||
    items.model != null ||
    items.activity ||
    items.ports ||
    items.todos != null ||
    items.indicators.length > 0
  );
}

/** The details left in the title's fold: `RowBeside` shows the rest, which never wraps out of sight. */
export function besideTitle(items: RowMetaItems): RowMetaItems {
  return { ...items, machine: null, todos: null, indicators: NO_INDICATORS };
}

/** A fixed row splits its details over two lines: the code, then the activity around it. */
export type RowMetaPart = "code" | "activity";

/** The items of one part of the details; all of them without a part. */
export function rowMetaPart(items: RowMetaItems, part: RowMetaPart | undefined): RowMetaItems {
  if (part === "code") {
    return {
      ...items,
      subagents: 0,
      label: null,
      machine: null,
      model: null,
      activity: false,
      ports: false,
      todos: null,
      indicators: NO_INDICATORS,
    };
  }
  if (part === "activity") return { ...items, branch: null, stats: null, pr: false };
  return items;
}
