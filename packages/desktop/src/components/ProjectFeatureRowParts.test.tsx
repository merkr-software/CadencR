import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import {
  getGetFeatureRowSummaryQueryKey,
  getPluginIndicatorsQueryKey,
  type AllocatedPort,
  type Feature,
  type FeatureRowSummaryResponse,
  type FeatureWorktreeInfo,
  type GitStats,
  type PluginIndicator,
  type PluginIndicatorList,
  type PluginIndicatorTone,
  type PrStatusSnapshot,
  type TodoProgress,
} from "@/api/generated";
import {
  noPluginIndicators,
  renderWithQueries,
  seedQuery,
} from "@/test-fixtures/render-with-queries";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig } from "@/lib/sidebar-config";
import type { PluginIndicators } from "@/lib/plugin-tabs/indicators";
import type { RowSummary } from "@/lib/sidebar-row-summary";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { FeatureRowBody, type FeatureRowBodyProps } from "./FeatureRowBody";
import { FeatureRowMetaLine } from "./ProjectFeatureRowParts";

vi.mock("@/components/ShortcutTooltip", () => ({
  ShortcutTooltip: ({ children }: { children: unknown }) => children,
}));

function configure(overrides: Partial<SidebarConfig>): void {
  useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, ...overrides } });
}

beforeEach(() => configure({}));

function feature(overrides: Partial<Feature> = {}): Feature {
  return {
    id: 5,
    project_id: 1,
    title: "A feature",
    status: "active",
    type: "ws-session",
    label: null,
    is_pinned: false,
    created_at: "2026-07-01T00:00:00Z",
    updated_at: "2026-07-01T00:00:00Z",
    ...overrides,
  } as Feature;
}

function snapshot(overrides: Partial<PrStatusSnapshot> = {}): PrStatusSnapshot {
  return {
    setup_required: false,
    feature_id: 5,
    fetched_at: 1,
    error: null,
    ci: { state: "none", checks: [] },
    pr: null,
    ...overrides,
  };
}

function port(overrides: Partial<AllocatedPort> = {}): AllocatedPort {
  return {
    port: 3000,
    pid: 999,
    process: "node",
    source: "agent",
    ...overrides,
  };
}

function lineElement(
  prStatus: PrStatusSnapshot | undefined,
  ports: readonly AllocatedPort[] = [],
  downloadCount = 0,
  extra: {
    feature?: Feature;
    worktree?: FeatureWorktreeInfo;
    gitStats?: GitStats;
    runningSubagentCount?: number;
    summary?: RowSummary;
    indicators?: readonly PluginIndicators[];
  } = {},
) {
  return (
    <FeatureRowMetaLine
      feature={extra.feature ?? feature()}
      worktree={extra.worktree}
      prStatus={prStatus}
      gitStats={extra.gitStats}
      runningSubagentCount={extra.runningSubagentCount}
      shellCount={0}
      browserCount={0}
      downloadCount={downloadCount}
      ports={ports}
      onOpenPort={vi.fn()}
      summary={extra.summary}
      indicators={extra.indicators}
    />
  );
}

function renderLine(...args: Parameters<typeof lineElement>) {
  return render(lineElement(...args));
}

function withTodos(todos: TodoProgress | null, error: string | null = null) {
  return lineElement(undefined, [], 0, { summary: { preview: null, todos, error } });
}

describe("FeatureRowMetaLine", () => {
  it("stays a single line when the row has nothing to show", () => {
    renderLine(undefined);

    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();
  });

  it("mounts for a forge error even with no proposal, so it can't be swallowed", () => {
    renderLine(snapshot({ error: "Bad credentials" }));

    expect(document.querySelector("[data-feature-meta-line]")).not.toBeNull();
    expect(screen.getByLabelText("Forge status error: Bad credentials")).toBeInTheDocument();
  });

  it("stays hidden for a clean snapshot with neither proposal nor error", () => {
    renderLine(snapshot());

    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();
  });

  it("mounts for an allocated port even when the row has nothing else to show", () => {
    renderLine(undefined, [port()]);

    expect(document.querySelector("[data-feature-meta-line]")).not.toBeNull();
    expect(screen.getByLabelText("Port 3000 in use")).toBeInTheDocument();
  });

  it("summarises several ports on one badge", () => {
    renderLine(undefined, [port(), port({ port: 5173, pid: 1000 })]);

    expect(screen.getByLabelText("Ports 3000, 5173 in use")).toBeInTheDocument();
    expect(screen.getByText("+1")).toBeInTheDocument();
  });

  describe("plugin indicators", () => {
    const plugin = (
      pluginId: string,
      first: Partial<PluginIndicator> = {},
      ...others: PluginIndicator[]
    ): PluginIndicators => {
      const shown: PluginIndicator = { icon: "tag", ...first };
      return {
        pluginId,
        name: `Plugin ${pluginId}`,
        first: shown,
        all: [shown, ...others],
        updatedAt: new Date().toISOString(),
      };
    };
    const chips = () => [...document.querySelectorAll("[data-feature-indicator]")];

    it("show their icon and text in a status color, and say who reports what on hover", () => {
      const indicators = [
        plugin("a", { icon: "eye", text: "3", tone: "warning", tooltip: "3 to review" }),
      ];
      renderLine(undefined, [], 0, { indicators });

      const chip = screen.getByRole("img", { name: "Plugin a: 3 to review · just now" });
      expect(chip).toHaveTextContent("3");
      expect(chip).toHaveAttribute("data-feature-indicator", "warning");
      expect(chip).toHaveAttribute("title", "Plugin a: 3 to review · just now");
      expect(chip.querySelector("svg")).toHaveAttribute("data-indicator-icon", "eye");
    });

    it("show the first of a plugin's list, and tell the others on hover", () => {
      const indicators = [
        plugin(
          "a",
          { icon: "x", text: "2", tone: "error", tooltip: "2 jobs failed" },
          { icon: "check", text: "14", tone: "success" },
          { icon: "clock" },
        ),
      ];
      renderLine(undefined, [], 0, { indicators });

      expect(chips()).toHaveLength(1);
      expect(chips()[0]).toHaveTextContent("2");
      expect(chips()[0].querySelectorAll("svg")).toHaveLength(1);
      expect(chips()[0]).toHaveAttribute(
        "title",
        "Plugin a · just now\n2 jobs failed\n14 · Success",
      );
    });

    it("come most urgent first, and fold past the third into one chip", () => {
      const indicators = [
        ...["a", "b", "c"].map((id) => plugin(id)),
        plugin("d", { tone: "error", tooltip: "Broken" }),
        plugin("e", { tone: "success" }),
      ];
      renderLine(undefined, [], 0, { indicators });

      expect(chips().map((chip) => chip.getAttribute("title"))).toEqual([
        "Plugin d: Broken · just now",
        "Plugin e: Success · just now",
        "Plugin a · just now",
        "Plugin b · just now\nPlugin c · just now",
      ]);
      expect(chips()[3]).toHaveTextContent("+2");
    });

    it("leave with the display option", () => {
      configure({ plugins: false });
      renderLine(undefined, [], 0, { indicators: [plugin("a")] });

      expect(chips()).toHaveLength(0);
    });
  });

  it("shows active downloads independently from browser tabs", () => {
    renderLine(undefined, [], 2);

    expect(screen.getByLabelText("2 browser downloads active")).toHaveTextContent("2");
    expect(screen.queryByLabelText(/browser tabs open/)).not.toBeInTheDocument();
  });
});

describe("FeatureRowMetaLine todo progress", () => {
  it("counts todos by default, unless switched off, and only while some are left", () => {
    configure({ todos: false });
    const { rerender } = render(withTodos({ done: 3, total: 7 }));
    expect(document.querySelector("[data-feature-todos]")).toBeNull();

    configure({});
    rerender(withTodos({ done: 3, total: 7 }));
    expect(screen.getByLabelText("3 of 7 todos done")).toHaveTextContent("3/7");

    rerender(withTodos({ done: 7, total: 7 }));
    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();
  });

  it("says when the todo progress couldn't load", () => {
    render(withTodos(null, "Service unreachable"));

    expect(
      screen.getByLabelText("Todo progress unavailable: Service unreachable"),
    ).toBeInTheDocument();
  });
});

describe("FeatureRowMetaLine display options", () => {
  const worktree = {
    feature_id: 5,
    worktree_path: "/repo/.worktrees/fix-login",
    worktree_branch: "fix/login",
    directory_exists: true,
    is_default_branch: false,
    is_main_worktree: false,
    live: true,
  } satisfies FeatureWorktreeInfo;
  const stats: GitStats = { insertions: 4, deletions: 2, files_changed: 1 };

  it("shows the branch only when asked to", () => {
    renderLine(undefined, [], 0, { worktree });
    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();

    configure({ branch: true });
    renderLine(undefined, [], 0, { worktree });
    expect(document.querySelector("[data-feature-branch]")).toHaveTextContent("fix/login");
  });

  it("drops each hidden element, and the line once nothing is left", () => {
    configure({ diff: false, ports: false, activity: false, pr: false });
    renderLine(snapshot({ error: "Bad credentials" }), [port()], 2, { gitStats: stats });
    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();
  });

  it("renders the label as a dot or not at all", () => {
    configure({ label: "dot" });
    const { unmount } = renderLine(undefined, [], 0, { feature: feature({ label: "bug" }) });
    expect(screen.getByRole("img", { name: "Label: bug" })).toHaveAttribute("title", "bug");
    unmount();

    configure({ label: "hidden" });
    renderLine(undefined, [], 0, { feature: feature({ label: "bug" }) });
    expect(document.querySelector("[data-feature-meta-line]")).toBeNull();
  });

  it("names the model on this line when the provider shows logo + model", () => {
    configure({ provider: "logo_model" });
    renderLine(undefined, [], 0, {
      feature: feature({ runtime_provider: "codex_cli", model_session: "gpt-5.4" }),
    });
    expect(document.querySelector("[data-feature-model]")).toHaveTextContent("gpt-5.4");
  });

  it("renders running sub-agents ahead of the label and regardless of display toggles", () => {
    configure({ diff: false, ports: false, activity: false, pr: false, label: "chip" });
    const { container, unmount } = renderLine(undefined, [], 0, {
      feature: feature({ label: "bug" }),
      runningSubagentCount: 2,
    });
    const meta = container.querySelector("[data-feature-meta-line]");
    expect(meta?.firstElementChild).toHaveAttribute("data-feature-subagents");
    expect(screen.getByLabelText("2 sub-agents running")).toHaveTextContent("2");
    expect(meta?.children[1]).toHaveAttribute("data-feature-label");
    unmount();

    configure({ diff: false, ports: false, activity: false, pr: false, label: "hidden" });
    renderLine(undefined, [], 0, { runningSubagentCount: 1 });
    expect(screen.getByLabelText("1 sub-agent running")).toHaveTextContent("1");
  });

  it("keeps running sub-agents hidden in compact rows", () => {
    configure({ compactRows: true, todos: false });
    render(rowBody({ runningSubagentCount: 3 }));
    expect(document.querySelector("[data-feature-subagents]")).toBeNull();
  });
});

function rowBody(overrides: Partial<FeatureRowBodyProps> = {}) {
  return (
    <FeatureRowBody
      feature={feature()}
      liveTitle={undefined}
      isAutoNaming={false}
      isArchived={false}
      hasWorktree={false}
      worktree={undefined}
      attention={{ state: "working", sourceFeatureId: 5 }}
      isActive={false}
      onOpenConversation={vi.fn()}
      prStatus={undefined}
      gitStats={undefined}
      shellCount={0}
      browserCount={0}
      downloadCount={0}
      ports={[]}
      onOpenPort={vi.fn()}
      {...overrides}
    />
  );
}

describe("FeatureRowBody todo progress", () => {
  const renderRow = renderWithQueries(noPluginIndicators, (client) =>
    seedQuery<FeatureRowSummaryResponse>(client, getGetFeatureRowSummaryQueryKey(5), {
      preview: null,
      todos: { done: 1, total: 4 },
    }),
  );
  const gitStats: GitStats = { insertions: 120, deletions: 14, files_changed: 3 };

  it("stays on the title's line, out of the fold that clips the details that don't fit", () => {
    renderRow(rowBody({ gitStats }));

    const progress = screen.getByLabelText("1 of 4 todos done");
    expect(progress.closest("[data-feature-title-line]")).not.toBeNull();
    expect(progress.closest("[data-feature-title-fold]")).toBeNull();
    expect(
      document.querySelector("[data-feature-diff]")?.closest("[data-feature-title-fold]"),
    ).not.toBeNull();
  });

  it("joins the other details when they have a line of their own", () => {
    configure({ uniformRows: false });
    renderRow(rowBody({ gitStats }));

    const progress = screen.getByLabelText("1 of 4 todos done");
    expect(progress.closest("[data-feature-meta-line]")).not.toBeNull();
    expect(progress.closest("[data-feature-title-line]")).toBeNull();
  });
});

describe("FeatureRowBody plugin indicators", () => {
  const reported = (plugin_id: string, tone: PluginIndicatorTone) => ({
    feature_id: 5,
    plugin_id,
    indicators: [{ icon: "tag" as const, text: "3", tone, tooltip: `${tone} from ${plugin_id}` }],
    updated_at: new Date().toISOString(),
  });
  const renderRow = (todos: TodoProgress | null) =>
    renderWithQueries((client) => {
      seedQuery<PluginIndicatorList>(client, getPluginIndicatorsQueryKey(), {
        plugins: ["checks", "deploy"].map((id) => ({ plugin_id: id, name: id })),
        shown: [reported("checks", "success"), reported("deploy", "error")],
      });
      seedQuery<FeatureRowSummaryResponse>(client, getGetFeatureRowSummaryQueryKey(5), {
        preview: null,
        todos,
      });
    })(rowBody());
  const chips = () => [...document.querySelectorAll("[data-feature-indicator]")];
  // One chip per plugin or "+1": the row's width decides which of the two shows.
  const perPlugin = [
    "deploy: error from deploy · just now",
    "checks: success from checks · just now",
    "checks: success from checks · just now",
  ];

  it("stay on the title's line, out of the fold, the most urgent first", () => {
    renderRow(null);

    expect(chips().map((chip) => chip.getAttribute("title"))).toEqual(perPlugin);
    expect(chips().map((chip) => chip.textContent)).toEqual(["3", "3", "+1"]);
    for (const chip of chips()) {
      expect(chip.closest("[data-feature-title-line]")).not.toBeNull();
      expect(chip.closest("[data-feature-title-fold]")).toBeNull();
    }
  });

  it("have one icon that names them all, for a narrow row that also shows todos", () => {
    renderRow({ done: 1, total: 4 });

    const [icon, ...others] = chips();
    expect(icon).toHaveTextContent("");
    expect(icon.getAttribute("title")).toBe(perPlugin.slice(0, 2).join("\n"));
    expect(others.map((chip) => chip.getAttribute("title"))).toEqual(perPlugin);
  });

  it("are not asked for with the option off, nor in a compact row", () => {
    configure({ plugins: false });
    const { unmount } = renderRow(null);
    expect(chips()).toHaveLength(0);
    unmount();

    configure({ compactRows: true });
    renderRow(null);
    expect(chips()).toHaveLength(0);
  });
});
