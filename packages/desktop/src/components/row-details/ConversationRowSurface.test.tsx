import { useRef, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import type { Feature } from "@/api/generated";
import { ContextMenuActionItem } from "@/components/ContextMenuActionItem";
import {
  clearDesktopBridgeOverrideForTests,
  setDesktopBridgeOverrideForTests,
} from "@/lib/desktop-bridge";
import {
  takeFocusBeforeUserOpen,
  usePendingGatePopoverStore,
} from "@/stores/pending-gate-popover-store";
import { act, fireEvent, render, screen, within } from "@/test-utils";
import { ConversationRowSurface } from "./ConversationRowSurface";
import type { RowDetailsProps } from "./RowDetails";

const mocks = vi.hoisted(() => ({ mobile: true, request: vi.fn() }));
vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => mocks.mobile }));
vi.mock("@/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/client")>()),
  customInstance: mocks.request,
}));

const FEATURE = {
  id: 5,
  uuid: "uuid-5",
  project_id: 1,
  title: "Fix the login",
  status: "active",
  created_at: "2026-12-01T00:00:00Z",
  runtime_provider: "claude_code",
} as Feature;

const onRowClick = vi.fn();
const onOpen = vi.fn();
const onRename = vi.fn();
const onClosed = vi.fn();
const onOpenPort = vi.fn();

function Surface({
  editing,
  ...details
}: { editing?: boolean } & Partial<RowDetailsProps>): ReactElement {
  const rowRef = useRef<HTMLDivElement>(null);
  return (
    <ConversationRowSurface
      rowRef={rowRef}
      editing={editing}
      onOpenConversation={onOpen}
      onCloseAutoFocus={onClosed}
      menu={<ContextMenuActionItem onSelect={onRename}>Rename</ContextMenuActionItem>}
      details={{
        feature: FEATURE,
        liveTitle: undefined,
        attention: { state: "idle", sourceFeatureId: 5 },
        worktree: undefined,
        prStatus: undefined,
        gitStats: undefined,
        shellCount: 0,
        browserCount: 0,
        downloadCount: 0,
        ports: [],
        onOpenPort,
        ...details,
      }}
    >
      <div ref={rowRef} role="button" tabIndex={0} data-testid="row" onClick={onRowClick} />
    </ConversationRowSurface>
  );
}

const finger = { pointerType: "touch", isPrimary: true, clientX: 10, clientY: 10 };
const elapse = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const row = () => screen.getByTestId("row");
const sheet = () => screen.queryByRole("dialog");

async function hold(ms = 500): Promise<void> {
  fireEvent.pointerDown(row(), finger);
  await elapse(ms);
}

/** Holds the row, then lifts the finger, whose click still lands on it. */
async function longPress(): Promise<HTMLElement> {
  await hold();
  fireEvent.pointerUp(row(), finger);
  fireEvent.click(row());
  await elapse(0);
  return screen.getByRole("dialog", { name: "Fix the login" });
}

describe("ConversationRowSurface on a phone", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mobile = true;
    for (const spy of [onRowClick, onOpen, onRename, onClosed, onOpenPort]) spy.mockReset();
    mocks.request.mockReset().mockImplementation(async ({ url }: { url: string }) => {
      if (url.endsWith("/row-summary")) return { preview: "All green", todos: null };
      if (url.endsWith("/row-details")) {
        return { agent_message: "All green", user_message: "Run the tests", todos: [] };
      }
      if (url.endsWith("/pending-gate")) {
        return {
          request_id: "r1",
          kind: "permission",
          payload: { tool_name: "Bash", tool_input: { command: "rm -rf build" } },
        };
      }
      return url.endsWith("/resources") ? [] : null;
    });
  });
  afterEach(() => {
    act(() => {
      usePendingGatePopoverStore.setState(usePendingGatePopoverStore.getInitialState());
    });
    vi.useRealTimers();
  });

  it("opens the details on a long press, which is not a tap on the row", async () => {
    render(<Surface />);
    const opened = await longPress();
    expect(opened).toHaveTextContent("All green");
    expect(opened).toHaveTextContent("Run the tests");
    expect(row()).toHaveAttribute("data-state", "open");
    // What carries the colors of its states and kinds (`sidebar-row-colors.css`).
    expect(opened.querySelector("[data-row-details]")).not.toBeNull();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("gives the focus back to the row", async () => {
    render(<Surface />);
    const opened = await longPress();
    fireEvent.keyDown(opened, { key: "Escape" });
    await elapse(500);
    expect(sheet()).toBeNull();
    expect(document.activeElement).toBe(row());
  });

  it("leaves the focus to what an action opened meanwhile", async () => {
    render(
      <>
        <Surface />
        <input />
      </>,
    );
    fireEvent.click(within(await longPress()).getByRole("button", { name: "Open" }));
    // Before the sheet, on its way out, hands the focus back.
    screen.getByRole("textbox").focus();
    await elapse(500);
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("leaves a tap and a scroll to the row and its list", async () => {
    render(<Surface />);
    await hold(100);
    fireEvent.pointerUp(row(), finger);
    fireEvent.click(row());
    expect(onRowClick).toHaveBeenCalledOnce();
    fireEvent.pointerDown(row(), finger);
    fireEvent.pointerMove(row(), { ...finger, clientY: 40 });
    await elapse(1_000);
    expect(sheet()).toBeNull();
  });

  it("opens on a right-click too, in a window narrow enough for this layout", async () => {
    render(<Surface />);
    expect(fireEvent.contextMenu(row())).toBe(false);
    await elapse(0);
    expect(sheet()).not.toBeNull();
  });

  it("opens the conversation, or one of its ports, in place of the sheet", async () => {
    render(<Surface ports={[{ port: 5173, pid: 9, process: "node", source: "agent" }]} />);
    fireEvent.click(within(await longPress()).getByRole("button", { name: /^Open .*5173/ }));
    await elapse(500);
    expect(onOpenPort).toHaveBeenCalledExactlyOnceWith(5173);
    expect(sheet()).toBeNull();
    fireEvent.click(within(await longPress()).getByRole("button", { name: "Open" }));
    await elapse(500);
    expect(onOpen).toHaveBeenCalledOnce();
    expect(sheet()).toBeNull();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("holds the row's menu, one tap away, and closes once an entry is picked", async () => {
    render(<Surface />);
    const opened = await longPress();
    fireEvent.click(within(opened).getByRole("button", { name: "Conversation actions" }));
    expect(opened).not.toHaveTextContent("All green");
    fireEvent.click(within(opened).getByRole("button", { name: "Back" }));
    expect(opened).toHaveTextContent("All green");
    fireEvent.click(within(opened).getByRole("button", { name: "Conversation actions" }));
    onClosed.mockClear(); // Strict mode mounts, unmounts and mounts the sheet again.
    fireEvent.click(within(opened).getByRole("button", { name: "Rename" }));
    await elapse(500);
    expect(onRename).toHaveBeenCalledOnce();
    expect(onClosed).toHaveBeenCalledOnce();
    expect(sheet()).toBeNull();
  });

  it("shows the request, and leads to its choices without making one", async () => {
    render(<Surface attention={{ state: "waiting", sourceFeatureId: 5 }} />);
    const opened = await longPress();
    await elapse(0);
    expect(opened).toHaveTextContent("rm -rf build");
    expect(within(opened).queryByRole("button", { name: /approve|allow/i })).toBeNull();
    fireEvent.click(within(opened).getByRole("button", { name: "Respond" }));
    await elapse(500);
    expect(sheet()).toBeNull();
    expect(usePendingGatePopoverStore.getState().open).toMatchObject({
      featureId: 5,
      surface: "sheet",
      origin: "user",
    });
    expect(mocks.request.mock.calls.every(([{ method }]) => method === "GET")).toBe(true);
    // Where the quick reply sends the focus back once it closes.
    expect(takeFocusBeforeUserOpen()).toBe(row());
  });

  it("leaves the label editor its own long press", async () => {
    render(<Surface editing />);
    await hold(1_000);
    expect(sheet()).toBeNull();
    expect(fireEvent.contextMenu(row())).toBe(true);
  });

  it("keeps the menu on a right-click where there is room for the details beside the row", async () => {
    mocks.mobile = false;
    render(<Surface />);
    fireEvent.contextMenu(row());
    await elapse(0);
    expect(screen.getByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
    expect(sheet()).toBeNull();
  });

  it("hides native views, which would cover the menu, until it closes", async () => {
    mocks.mobile = false;
    const setBrowserSuppressed = vi.fn(async () => undefined);
    setDesktopBridgeOverrideForTests({ isElectron: true, setBrowserSuppressed });
    onTestFinished(clearDesktopBridgeOverrideForTests);
    render(<Surface />);
    expect(setBrowserSuppressed).not.toHaveBeenCalled();
    fireEvent.contextMenu(row());
    await elapse(0);
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await elapse(500);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(setBrowserSuppressed).toHaveBeenLastCalledWith(false);
  });
});
