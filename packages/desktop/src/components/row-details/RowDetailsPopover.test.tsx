import { useRef, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature, FeatureWorktreeInfo, PrStatusSnapshot, TodoEntry } from "@/api/generated";
import { noteFocusNavigation } from "@/lib/focus-navigation";
import { DEFAULT_SIDEBAR_CONFIG, type SidebarConfig } from "@/lib/sidebar-config";
import { usePendingGatePopoverStore } from "@/stores/pending-gate-popover-store";
import {
  closeRowDetails,
  holdRowPopover,
  leaveRowPopover,
  useRowDetailsStore,
} from "@/stores/row-details-store";
import { useSessionStatusStore } from "@/stores/session-status-store";
import { useSidebarConfigStore } from "@/stores/sidebar-config-store";
import { act, createTestQueryClient, fireEvent, render, screen } from "@/test-utils";
import type { RowDetailsProps } from "./RowDetails";
import { RowDetailsPopover } from "./RowDetailsPopover";

const mocks = vi.hoisted(() => ({ mobile: false, request: vi.fn() }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.mobile }));
vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: mocks.request,
}));

const LONG_BRANCH = "feature/a-branch-name-no-sidebar-ever-had-the-room-to-show";

const feature = (id: number, overrides: Partial<Feature> = {}): Feature =>
  ({
    id,
    uuid: `uuid-${id}`,
    project_id: 1,
    title: `Conversation ${id}`,
    status: "active",
    created_at: "2026-12-01T00:00:00Z",
    runtime_provider: "claude_code",
    model_session: "opus",
    thinking_effort: "high",
    ...overrides,
  }) as Feature;

const TODOS: TodoEntry[] = [
  { content: "Write the tests", active_form: "Writing the tests", status: "completed" },
  { content: "Run them", active_form: "Running them", status: "in_progress" },
  { content: "Ship", active_form: null, status: "pending" },
];

/** What the service answers, by the end of the path. */
let answers: Record<string, unknown>;

function Row({
  id = 5,
  waits = false,
  onRowClick,
  ...overrides
}: {
  id?: number;
  /** Shows the icon that opens its quick reply. */
  waits?: boolean;
  onRowClick?: () => void;
} & Partial<RowDetailsProps>): ReactElement {
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={rowRef} role="button" tabIndex={0} data-testid={`row-${id}`} onClick={onRowClick}>
        {waits && <i data-gate-trigger="" data-gate-feature-id={id} data-gate-surface="tree" />}
      </div>
      <RowDetailsPopover
        rowRef={rowRef}
        feature={feature(id)}
        liveTitle={undefined}
        attention={{ state: "idle", sourceFeatureId: id }}
        worktree={undefined}
        prStatus={undefined}
        gitStats={undefined}
        shellCount={0}
        browserCount={0}
        downloadCount={0}
        ports={[]}
        onOpenPort={vi.fn()}
        {...overrides}
      />
    </>
  );
}

const details = () => document.querySelector<HTMLElement>("[data-row-details]");
const row = (id = 5) => screen.getByTestId(`row-${id}`);
const elapse = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const mouse = { pointerType: "mouse" };

async function point(id = 5): Promise<void> {
  fireEvent.pointerEnter(row(id), mouse);
  await elapse(450);
}

describe("RowDetailsPopover", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mobile = false;
    answers = {
      "row-summary": { preview: "All green, and…", todos: { done: 1, total: 3 } },
      "row-details": {
        agent_message: "All green, and ready to ship.",
        user_message: "Run the tests, then\nship it",
        todos: TODOS,
      },
      resources: [],
      "pending-gate": {
        request_id: "r1",
        kind: "permission",
        payload: { tool_name: "Bash", tool_input: { command: "pnpm test --run" } },
      },
    };
    mocks.request.mockReset().mockImplementation(async ({ url }: { url: string }) => {
      const answer = answers[url.slice(url.lastIndexOf("/") + 1)];
      return answer ?? null;
    });
  });
  afterEach(() => {
    act(() => {
      closeRowDetails();
      usePendingGatePopoverStore.setState(usePendingGatePopoverStore.getInitialState());
      useSessionStatusStore.setState({ bySession: {} });
      useSidebarConfigStore.setState({ config: DEFAULT_SIDEBAR_CONFIG });
    });
    vi.useRealTimers();
  });

  describe("shows and leaves", () => {
    it("once the pointer has rested on the row, not when it only crosses it", async () => {
      render(<Row />);
      fireEvent.pointerEnter(row(), mouse);
      await elapse(200);
      fireEvent.pointerLeave(row(), mouse);
      await elapse(1_000);
      expect(details()).toBeNull();

      await point();
      expect(details()).toHaveTextContent("Conversation 5");
    });

    it("stays while the pointer is on it, and goes once it has left both", async () => {
      render(<Row />);
      await point();
      fireEvent.pointerLeave(row(), mouse);
      await elapse(100);
      fireEvent.pointerEnter(details()!, mouse);
      await elapse(1_000);
      expect(details()).not.toBeNull();

      fireEvent.pointerLeave(details()!, mouse);
      await elapse(300);
      expect(details()).toBeNull();
    });

    it("stays for a pointer so fast that it arrives before the row says it left", async () => {
      render(<Row />);
      await point();
      fireEvent.pointerEnter(details()!, mouse);
      fireEvent.pointerLeave(row(), mouse);
      await elapse(1_000);
      expect(details()).not.toBeNull();

      fireEvent.pointerLeave(details()!, mouse);
      await elapse(300);
      expect(details()).toBeNull();
    });

    it("one row at a time, sooner from one to the next", async () => {
      render(
        <>
          <Row id={5} />
          <Row id={6} />
        </>,
      );
      await point(5);
      fireEvent.pointerLeave(row(5), mouse);
      fireEvent.pointerEnter(row(6), mouse);
      await elapse(220);
      expect(document.querySelectorAll("[data-row-details]")).toHaveLength(1);
      expect(details()).toHaveTextContent("Conversation 6");
    });

    it("closes on a press, until the pointer comes back", async () => {
      render(<Row />);
      await point();
      fireEvent.pointerDown(row(), mouse);
      expect(details()).toBeNull();
      fireEvent.pointerEnter(row(), mouse);
      await elapse(1_000);
      expect(details()).toBeNull();

      fireEvent.pointerLeave(row(), mouse);
      await point();
      expect(details()).not.toBeNull();
    });

    it.each(["pointer", "keyboard"])("lets Escape through when opened by %s", async (by) => {
      render(<Row />);
      if (by === "pointer") await point();
      else {
        noteFocusNavigation();
        act(() => row().focus());
        await elapse(450);
      }
      expect(details()).not.toBeNull();
      const reached = vi.fn();
      const listener = (event: KeyboardEvent): void => reached(event.defaultPrevented);
      window.addEventListener("keydown", listener);
      fireEvent.keyDown(document.body, { key: "Escape" });
      window.removeEventListener("keydown", listener);
      expect(details()).toBeNull();
      expect(reached).toHaveBeenCalledExactlyOnceWith(false);
    });

    it("follows the sidebar's keyboard navigation, not a focus it did not move", async () => {
      render(<Row />);
      act(() => row().focus());
      await elapse(1_000);
      expect(details()).toBeNull();

      act(() => row().blur());
      noteFocusNavigation();
      act(() => row().focus());
      await elapse(450);
      expect(details()).not.toBeNull();
      expect(document.activeElement).toBe(row());

      // Opening the conversation is done with reading about it.
      fireEvent.keyDown(row(), { key: "Enter" });
      expect(details()).toBeNull();
    });

    it("gives back the focus that a press inside took", async () => {
      render(
        <>
          <input aria-label="Composer" />
          <Row />
        </>,
      );
      const composer = screen.getByRole("textbox", { name: "Composer" });
      act(() => composer.focus());
      await point();
      expect(document.activeElement).toBe(composer);

      fireEvent.pointerEnter(details()!, mouse);
      act(() => details()!.closest<HTMLElement>("[data-slot=popover-content]")!.focus());
      expect(document.activeElement).not.toBe(composer);
      fireEvent.pointerLeave(details()!, mouse);
      await elapse(400);
      expect(details()).toBeNull();
      expect(document.activeElement).toBe(composer);
    });

    it("opens nothing for a row that left before its delay was over", async () => {
      const { unmount } = render(<Row />);
      fireEvent.pointerEnter(row(), mouse);
      await elapse(100);
      unmount();
      await elapse(1_000);
      expect(useRowDetailsStore.getState().open).toBeNull();
    });

    it("never for a finger, nor in the phone layout", async () => {
      const { rerender } = render(<Row />);
      fireEvent.pointerEnter(row(), { pointerType: "touch" });
      await elapse(1_000);
      expect(details()).toBeNull();

      mocks.mobile = true;
      rerender(<Row liveTitle="phone" />);
      await point();
      expect(details()).toBeNull();
    });
  });

  describe("on a row that waits for an answer", () => {
    const quickReply = () => usePendingGatePopoverStore.getState().open;
    const openCard = (featureId: number, origin: "auto" | "user") =>
      act(() =>
        usePendingGatePopoverStore.getState().openGate({ featureId, surface: "tree", origin }),
      );
    const setMode = (gatePopover: SidebarConfig["gatePopover"]) =>
      act(() =>
        useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, gatePopover } }),
      );
    const leave = (id: number) => fireEvent.pointerLeave(row(id), mouse);

    beforeEach(() => {
      setMode("auto");
      const waiting = { status: "question", kind: "question" } as const;
      useSessionStatusStore.setState({
        bySession: {
          1: { ...waiting, featureId: 5, seq: 1, requestId: "r1" },
          2: { ...waiting, featureId: 9, seq: 1, requestId: "r9" },
        },
      });
    });

    it.each(["auto", "hover"] as const)(
      "opens its quick reply, not its details (%s), while the pointer is on either",
      async (mode) => {
        setMode(mode);
        render(<Row waits />);
        await point();
        expect(quickReply()).toMatchObject({ featureId: 5, surface: "tree", origin: "hover" });
        expect(details()).toBeNull();

        leave(5);
        act(() => holdRowPopover());
        await elapse(1_000);
        expect(quickReply()).not.toBeNull();

        act(() => leaveRowPopover());
        await elapse(300);
        expect(quickReply()).toBeNull();
      },
    );

    it("opens its details when a quick reply takes a click", async () => {
      setMode("click");
      render(<Row waits attention={{ state: "waiting", sourceFeatureId: 5 }} />);
      await point();
      expect(quickReply()).toBeNull();
      expect(details()).toHaveTextContent("pnpm test --run");
    });

    it("gives its place back to the card it replaced", async () => {
      render(<Row waits />);
      openCard(9, "auto");
      await point();
      expect(quickReply()).toMatchObject({ featureId: 5, origin: "hover" });
      leave(5);
      await elapse(300);
      expect(quickReply()).toMatchObject({ featureId: 9, origin: "auto" });
    });

    it("leaves the answer under way alone, details included", async () => {
      render(
        <>
          <Row waits />
          <Row id={6} />
        </>,
      );
      openCard(9, "user");
      await point(5);
      leave(5);
      await point(6);
      expect(quickReply()).toMatchObject({ featureId: 9, origin: "user" });
      expect(details()).toBeNull();
    });

    it("keeps another conversation's card above the details", async () => {
      render(<Row id={6} />);
      openCard(9, "auto");
      await point(6);
      expect(quickReply()).toMatchObject({ featureId: 9 });
      const surface = details()!.closest("[data-slot=popover-content]");
      expect(surface).toHaveClass("z-[49]");
      expect(surface).not.toHaveClass("z-50");
    });
  });

  describe("tells", () => {
    it("the todos in full, the current one as the agent words it", async () => {
      render(<Row />);
      await point();
      expect(screen.getByLabelText("1 of 3 todos done")).toHaveTextContent("1/3");
      const items = [...details()!.querySelectorAll("[data-todo-status]")];
      expect(items.map((item) => item.textContent)).toEqual([
        "Write the tests",
        "Running them",
        "Ship",
      ]);
    });

    it("how far the list is, a segment per todo", async () => {
      render(<Row />);
      await point();
      expect(details()!.querySelector("[data-todo-bar]")!.children).toHaveLength(3);
    });

    it("asks for the list only once it shows", async () => {
      render(<Row />);
      const asked = () =>
        mocks.request.mock.calls.filter(([{ url }]) => url.endsWith("/row-details"));
      await elapse(1_000);
      expect(asked()).toHaveLength(0);
      await point();
      expect(asked()).toHaveLength(1);
    });

    it("the agent's last message, then the user's, each cut to a few lines", async () => {
      render(<Row />);
      await point();
      const [, agent, user] = [...details()!.querySelectorAll("section")];
      expect(agent).toHaveTextContent("Agent's last messageAll green, and ready to ship.");
      expect(user).toHaveTextContent("Your last messageRun the tests, then ship it");
      for (const block of [agent, user]) {
        expect(block!.querySelector("p")!.className).toMatch(/\bline-clamp-\d\b/);
      }
    });

    it("why something is missing, once, beside what did come", async () => {
      const failing = (path: string) =>
        mocks.request.mockImplementation(async ({ url }: { url: string }) => {
          if (url.endsWith(path)) throw new Error("database is locked");
          return answers[url.slice(url.lastIndexOf("/") + 1)] ?? null;
        });
      failing("/row-details");
      const { unmount } = render(<Row />, { queryClient: createTestQueryClient() });
      await point();
      expect(screen.getByRole("alert")).toHaveTextContent("database is locked");
      expect(details()).toHaveTextContent("All green, and…");
      unmount();

      // Neither says whether there is a message.
      mocks.request.mockImplementation(async ({ url }: { url: string }) => {
        if (url.endsWith("/row-details")) throw new Error("database is locked");
        return url.endsWith("/row-summary") ? { preview: null, todos: null } : null;
      });
      const codeOnly = render(<Row />, { queryClient: createTestQueryClient() });
      await point();
      expect(screen.getByRole("alert")).toHaveTextContent("database is locked");
      expect(details()).not.toHaveTextContent("No message yet");
      codeOnly.unmount();

      failing("/row-summary");
      render(<Row />, { queryClient: createTestQueryClient() });
      await point();
      expect(screen.getByRole("alert")).toHaveTextContent("database is locked");
      expect(details()).toHaveTextContent("All green, and ready to ship.");
      expect(details()).not.toHaveTextContent("No message yet");
    });

    it("what is left of a long list, the todos under way first, and counts the rest", async () => {
      const todo = (index: number, status: TodoEntry["status"]): TodoEntry => ({
        content: `Todo ${index}`,
        active_form: null,
        status,
      });
      const todos = Array.from({ length: 16 }, (_, index) =>
        todo(index + 1, index < 5 ? "completed" : index === 14 ? "in_progress" : "pending"),
      );
      answers["row-summary"] = { preview: "On it", todos: { done: 5, total: 16 } };
      answers["row-details"] = { agent_message: "On it", user_message: null, todos };
      render(<Row />, { queryClient: createTestQueryClient() });
      await point();
      const lines = [...details()!.querySelectorAll("[data-todo-status]")];
      expect(lines.map((line) => line.textContent)).toEqual(
        [6, 7, 8, 9, 10, 15].map((index) => `Todo ${index}`),
      );
      expect(details()).toHaveTextContent("5 done");
      expect(details()).toHaveTextContent("5 more to do");
    });

    it("the whole branch, and what goes on", async () => {
      const worktree = { feature_id: 5, worktree_branch: LONG_BRANCH } as FeatureWorktreeInfo;
      render(
        <Row
          worktree={worktree}
          feature={feature(5, { label: "bug" })}
          gitStats={{ insertions: 12, deletions: 3, files_changed: 2 }}
          shellCount={2}
          browserCount={1}
          downloadCount={3}
          runningSubagentCount={1}
          ports={[{ port: 5173, pid: 9, process: "node", source: "agent" }]}
        />,
      );
      await point();
      for (const text of [
        LONG_BRANCH,
        "bug",
        "+12",
        "2 files changed",
        ":5173",
        "started by the agent",
        "2 shell commands running",
        "1 sub-agent running",
        "1 browser tab open",
        "3 browser downloads active",
      ]) {
        expect(details()).toHaveTextContent(text);
      }
    });

    it("every indicator of every plugin, the most urgent plugin first", async () => {
      const indicator = (text: string | null, tone: string, tooltip: string | null) => ({
        icon: "test",
        text,
        tone,
        tooltip,
      });
      answers["plugin-indicators"] = {
        plugins: [
          { plugin_id: "deploy", name: "Deployments" },
          { plugin_id: "tests", name: "Test runner" },
        ],
        shown: [
          { plugin_id: "deploy", indicators: [indicator("v12", "success", null)] },
          {
            plugin_id: "tests",
            indicators: [
              indicator("2", "error", "2 tests fail in auth.test.ts"),
              indicator("41s", "neutral", "The last run took 41 seconds"),
            ],
          },
        ].map((shown) => ({ ...shown, feature_id: 5, updated_at: new Date().toISOString() })),
      };
      render(<Row />, { queryClient: createTestQueryClient() });
      await point();
      const plugins = [...details()!.querySelectorAll("[data-row-details-rail] section")];
      expect(plugins.map((plugin) => plugin.textContent)).toEqual([
        "Test runnerjust now22 tests fail in auth.test.ts41sThe last run took 41 seconds",
        "Deploymentsjust nowv12Success",
      ]);
    });

    it("the agent and what it costs, in place of a bubble on its mark", async () => {
      render(<Row />);
      await point();
      expect(details()).toHaveTextContent("Claude · opus · High");
      expect(details()).toHaveTextContent("No running process");
    });

    it("the pending request in full", async () => {
      render(<Row attention={{ state: "waiting", sourceFeatureId: 5 }} />);
      await point();
      expect(details()).toHaveTextContent("Waiting on you");
      const request = () => details()!.querySelector("[data-row-details-request]");
      expect(request()).toHaveTextContent("The agent asks for permission");
      expect(request()!.querySelector("pre")).toHaveTextContent("pnpm test --run");
      expect(request()!.compareDocumentPosition(screen.getByText("Todos"))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it("each question the agent asks", async () => {
      const questions = ["Which database?", "Which region?"];
      answers["pending-gate"] = {
        request_id: "r1",
        kind: "question",
        payload: {
          tool_name: "AskUserQuestion",
          tool_input: {
            questions: questions.map((question) => ({
              question,
              header: "Setup",
              multiSelect: false,
              options: [{ label: "The first", description: "" }],
            })),
          },
        },
      };
      render(<Row attention={{ state: "waiting", sourceFeatureId: 5 }} />, {
        queryClient: createTestQueryClient(),
      });
      await point();
      expect(details()).toHaveTextContent("The agent asks a question");
      for (const question of questions) expect(details()).toHaveTextContent(question);
    });

    it("each pull request with its title and failing checks, and opens it", async () => {
      const onOpenPr = vi.fn();
      const onRowClick = vi.fn();
      const prStatus = {
        feature_id: 5,
        fetched_at: 1,
        setup_required: false,
        pr: { number: 42, title: "Fix the login", state: "open", pr_label: "Pull request" },
        ci: { state: "failing", checks: [{ name: "lint", state: "failing", url: null }] },
      } as unknown as PrStatusSnapshot;
      render(<Row prStatus={prStatus} onOpenPr={onOpenPr} onRowClick={onRowClick} />);
      await point();
      expect(details()).toHaveTextContent("#42 Fix the login");
      expect(screen.getByText("checks failing")).toHaveClass("text-[var(--acc-red)]");
      expect(details()).toHaveTextContent("lint");

      fireEvent.click(screen.getByRole("button", { name: /^Open Pull request #42/ }));
      expect(onOpenPr).toHaveBeenCalledExactlyOnceWith(null);
      expect(onRowClick).not.toHaveBeenCalled();
      expect(details()).toBeNull();
    });

    it("no pull request once its option is off, and keeps the rest of the code", async () => {
      act(() =>
        useSidebarConfigStore.setState({ config: { ...DEFAULT_SIDEBAR_CONFIG, detailsPr: false } }),
      );
      const prStatus = {
        feature_id: 5,
        pr: { number: 42, title: "Fix the login", state: "open", pr_label: "Pull request" },
      } as unknown as PrStatusSnapshot;
      const worktree = { feature_id: 5, worktree_branch: LONG_BRANCH } as FeatureWorktreeInfo;
      render(<Row prStatus={prStatus} worktree={worktree} />);
      await point();
      expect(details()).toHaveTextContent(LONG_BRANCH);
      expect(details()).not.toHaveTextContent("#42");
    });

    it("no empty block: no todos, no code, and says when there is no message yet", async () => {
      answers["row-summary"] = { preview: null, todos: null };
      answers["row-details"] = { agent_message: null, user_message: null, todos: [] };
      render(<Row feature={feature(5, { runtime_provider: null })} />, {
        queryClient: createTestQueryClient(),
      });
      await point();
      expect(details()!.querySelectorAll("section")).toHaveLength(1);
      expect(details()!.querySelector("[data-row-details-rail]")).toBeNull();
      expect(details()).toHaveTextContent("Conversation 5");
      expect(details()).toHaveTextContent("No message yet");
    });
  });
});
