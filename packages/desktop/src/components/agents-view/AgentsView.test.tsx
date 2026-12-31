import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@/api/generated";
import { API_BASE_URL, server } from "@/test/msw-server";
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import type { AttentionState } from "@/lib/sidebar-attention";
import { isPaneInUse, useAgentsViewStore } from "@/stores/agents-view-store";
import { activateFeatureTab, useFeatureLayoutStore } from "@/stores/feature-layout-store";
import { useSessionStatusStore, type SessionStatusEntry } from "@/stores/session-status-store";
import { useUnreadStore } from "@/stores/unread-store";
import { AgentsView } from "./AgentsView";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  toast: Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), promise: vi.fn() }),
  mounts: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@/lib/toast", () => ({ toast: mocks.toast }));
vi.mock("@/hooks/useElementSize", () => {
  const size = { width: 1200, height: 800 };
  return { useElementSize: () => size, useElementWidth: () => size.width };
});
vi.mock("@/components/ProjectBadge", () => ({ ProjectBadge: () => null }));
vi.mock("@/components/SidebarCollapsedChrome", () => ({ SidebarCollapsedChrome: () => null }));
vi.mock("@/contexts/ResolvedModelContext", () => ({
  ResolvedModelProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/WebSocketSessionFeatureBlock", async () => {
  const { useEffect } = await import("react");
  return {
    WebSocketSessionFeatureBlock: (props: {
      featureId: number;
      requestedFocusTab?: string;
      stripTitle: ReactNode;
      stripActions: ReactNode;
    }) => {
      useEffect(() => mocks.mounts(props.featureId), [props.featureId]);
      return (
        <div>
          <div data-pane-tab-strip>
            {props.stripTitle}
            {props.stripActions}
          </div>
          <textarea
            aria-label={`Message ${props.featureId}`}
            data-focus-asked={props.requestedFocusTab}
          />
        </div>
      );
    },
  };
});

const projects: Project[] = ["Shop", "Payments"].map((name, index) => ({
  id: index + 1,
  name,
  path: `/${name}`,
  created_at: "2026-01-01T00:00:00Z",
  path_missing: false,
}));

function feature(id: number, title: string, projectId = 1): Feature {
  return {
    id,
    title,
    project_id: projectId,
    is_pinned: false,
    created_at: "2026-01-01T00:00:00Z",
    last_activity_at: "2026-01-01T00:00:00Z",
    status: "active",
    type: "ws-session",
  } as Feature;
}

const initialView = useAgentsViewStore.getState();
let features: Feature[] = [];

/** Put conversations in these states, as the service's events would. */
function setStates(states: Record<number, AttentionState>): void {
  const bySession: Record<string, SessionStatusEntry> = {};
  const byFeature: Record<number, true> = {};
  for (const [key, state] of Object.entries(states)) {
    const featureId = Number(key);
    if (state === "unread") byFeature[featureId] = true;
    if (state !== "working" && state !== "waiting") continue;
    bySession[`ws-feature-${key}`] = {
      status: state === "working" ? "agent" : "question",
      kind: state === "waiting" ? "question" : null,
      featureId,
      seq: 1,
    } as SessionStatusEntry;
  }
  useSessionStatusStore.setState({ bySession, hasSnapshot: true });
  useUnreadStore.setState({ byFeature, failedByFeature: {}, markedOrder: {} });
}

const pane = (name: string): HTMLElement => screen.getByRole("region", { name });
const paneNames = (): string[] =>
  screen
    .queryAllByRole("region")
    .filter((element) => element.hasAttribute("data-agent-pane"))
    .map((element) => element.getAttribute("aria-label") ?? "");

async function open(states: Record<number, AttentionState>) {
  setStates(states);
  const view = render(<AgentsView />);
  await waitFor(() => expect(paneNames().length).toBeGreaterThan(0));
  await settled();
  return view;
}

/** Conversations mount one a frame: wait for every pane in view to hold its own. */
const settled = (): Promise<void> =>
  waitFor(() =>
    expect(screen.queryAllByLabelText(/^Message \d+$/)).toHaveLength(paneNames().length),
  );

function press(key: string, code: string, extra: KeyboardEventInit = {}): void {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    code,
    metaKey: true,
    altKey: true,
    ...extra,
  });
}

describe("AgentsView", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    useAgentsViewStore.setState(initialView, true);
    useFeatureLayoutStore.setState({ features: {} });
    features = [
      feature(1, "Cart page"),
      feature(2, "Button color"),
      feature(3, "VAT rules", 2),
      feature(4, "Old migration", 2),
    ];
    server.use(
      http.get(`${API_BASE_URL}/api/features/active`, () => HttpResponse.json(features)),
      http.get(`${API_BASE_URL}/api/projects`, () => HttpResponse.json(projects)),
      http.get(`${API_BASE_URL}/api/features/:id/settings`, () => HttpResponse.json([])),
      http.get(`${API_BASE_URL}/api/workspace/settings`, () => HttpResponse.json([])),
      http.get(`${API_BASE_URL}/api/workspace/settings/:key`, () =>
        HttpResponse.json({ value: null }),
      ),
    );
  });

  it("shows the agents that work or wait, and keeps them once finished until tidied up", async () => {
    const { user } = await open({ 1: "working", 2: "waiting" });
    expect(paneNames()).toEqual(["Cart page", "Button color"]);

    act(() => setStates({ 1: "unread", 2: "waiting", 3: "working" }));
    expect(paneNames()).toEqual(["Cart page", "Button color", "VAT rules"]);
    expect(screen.queryByRole("button", { name: /^Tidy up/ })).toBeNull();

    // Reading it is not a reason to leave either.
    await user.click(within(pane("Cart page")).getByRole("textbox"));
    expect(useUnreadStore.getState().byFeature[1]).toBeUndefined();
    expect(paneNames()).toContain("Cart page");

    await user.click(screen.getByRole("button", { name: "Tidy up (1)" }));
    expect(paneNames()).toEqual(["Button color", "VAT rules"]);
    const [, options] = mocks.toast.mock.calls.at(-1) as [string, { action: { onClick(): void } }];
    act(() => options.action.onClick());
    expect(paneNames()).toContain("Cart page");
  });

  it("shows the agents of a project added from another device", async () => {
    let reads = 0;
    server.use(
      http.get(`${API_BASE_URL}/api/projects`, () => {
        reads += 1;
        return HttpResponse.json(reads === 1 ? projects.slice(0, 1) : projects);
      }),
    );
    await open({ 1: "working", 3: "working" });
    await waitFor(() => expect(paneNames()).toEqual(["Cart page", "VAT rules"]));
    expect(reads).toBe(2);
  });

  it("says that the projects could not be read, without asking for them again and again", async () => {
    let reads = 0;
    server.use(
      http.get(`${API_BASE_URL}/api/projects`, () => {
        reads += 1;
        return HttpResponse.json({ error: "Database is locked" }, { status: 400 });
      }),
    );
    setStates({ 1: "working" });
    render(<AgentsView />);
    await screen.findByText("Database is locked");
    const before = reads;
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(reads).toBe(before);
    expect(screen.getByText("Database is locked")).toBeInTheDocument();
  });

  it("gives the conversations back one at a time after a view with nobody", async () => {
    await open({ 1: "working", 2: "working", 3: "working" });
    act(() => useAgentsViewStore.getState().setFilter({ onlyForMe: true }));
    expect(paneNames()).toEqual([]);
    act(() => useAgentsViewStore.getState().setFilter({ onlyForMe: false }));
    expect(paneNames()).toHaveLength(3);
    // Only the pane in use has its own from the first frame.
    expect(screen.queryAllByLabelText(/^Message \d+$/).length).toBeLessThan(2);
    await settled();
  });

  it("asks for no page frame, which would double the edge of its panes", async () => {
    const { container } = await open({ 1: "working" });
    // What `theme-chrome.css` draws the frame on, around the panes and inside them.
    expect(container.querySelector('[data-feature-chrome="standard"]')).toBeNull();
  });

  it("takes a pane off, and brings it back when the agent asks something", async () => {
    const { user } = await open({ 1: "working", 2: "working" });
    await user.click(
      within(pane("Cart page")).getByRole("button", { name: /Take off the screen/ }),
    );
    expect(paneNames()).toEqual(["Button color"]);
    act(() => setStates({ 1: "waiting", 2: "working" }));
    expect(paneNames()).toEqual(["Cart page", "Button color"]);
  });

  it("brings a pane taken off back when it starts another turn or fails, not when it ends", async () => {
    const { user } = await open({ 1: "working", 2: "working" });
    await user.click(
      within(pane("Cart page")).getByRole("button", { name: /Take off the screen/ }),
    );
    act(() => setStates({ 1: "unread", 2: "working" }));
    expect(paneNames()).toEqual(["Button color"]);
    act(() => setStates({ 1: "working", 2: "working" }));
    expect(paneNames()).toEqual(["Cart page", "Button color"]);
  });

  it("keeps its panes, and what they hold, while the app reconnects", async () => {
    await open({ 1: "working", 2: "working" });
    const field = within(pane("Cart page")).getByRole("textbox");
    act(() => field.focus());
    act(() => useSessionStatusStore.setState({ hasSnapshot: false }));
    expect(document.activeElement).toBe(field);
    act(() => setStates({ 1: "working", 2: "waiting" }));
    expect(document.activeElement).toBe(field);
    expect(mocks.mounts).toHaveBeenCalledTimes(2);
  });

  it("doesn't take the focus for reading: the window gives it back on its own", async () => {
    const { user } = await open({ 1: "working", 2: "working" });
    const field = within(pane("Cart page")).getByRole("textbox");
    await user.click(field);
    act(() => setStates({ 1: "unread", 2: "working" }));
    fireEvent.focusIn(field);
    expect(useUnreadStore.getState().byFeature[1]).toBe(true);
    await user.keyboard("a");
    expect(useUnreadStore.getState().byFeature[1]).toBeUndefined();
  });

  it("leaves the focus on the page when the pane that has it goes", async () => {
    const { user } = await open({ 1: "working", 2: "working" });
    await user.click(
      within(pane("Cart page")).getByRole("button", { name: /Take off the screen/ }),
    );
    expect(document.activeElement).toHaveAttribute("data-agents-strip");
  });

  it("moves an agent without moving it in the page, which would reload what it embeds", async () => {
    await open({ 1: "working", 2: "working", 3: "working" });
    const order = paneNames();
    const left = pane("Cart page").style.left;
    act(() => useAgentsViewStore.getState().swap(1, 3));
    expect(pane("Cart page").style.left).not.toBe(left);
    expect(paneNames()).toEqual(order);
    expect(mocks.mounts).toHaveBeenCalledTimes(3);
  });

  it("puts a narrowed view back after tidying it up", async () => {
    await open({ 1: "waiting", 2: "waiting", 3: "working" });
    act(() => useAgentsViewStore.getState().setFilter({ onlyForMe: true }));
    act(() => setStates({ 1: "working", 2: "waiting", 3: "working" }));
    expect(paneNames()).toEqual(["Cart page", "Button color"]);
    fireEvent.click(screen.getByRole("button", { name: "Tidy up (1)" }));
    expect(paneNames()).toEqual(["Button color"]);
    const [, options] = mocks.toast.mock.calls.at(-1) as [string, { action: { onClick(): void } }];
    act(() => options.action.onClick());
    expect(paneNames()).toEqual(["Cart page", "Button color"]);
  });

  it("goes to an agent from the find field, on screen or not", async () => {
    const { user } = await open({ 1: "working", 2: "working" });
    const field = screen.getByRole("combobox", { name: "Find an agent or filter" });
    await user.type(field, "migration{Enter}");
    expect(paneNames()).toContain("Old migration");
    await waitFor(() => expect(pane("Old migration")).toHaveAttribute("aria-current", "true"));
    expect(field).toHaveValue("");
  });

  it("narrows the page to a value picked in the field, and removes it as a chip", async () => {
    const { user } = await open({ 1: "working", 2: "working", 3: "working" });
    const field = screen.getByRole("combobox", { name: "Find an agent or filter" });
    await user.type(field, "payments");
    const list = await screen.findByRole("listbox");
    await user.click(within(list).getByRole("option", { name: /^Payments\s*2$/ }));
    // A filter looks among all conversations, those at rest included.
    expect(paneNames()).toEqual(["VAT rules", "Old migration"]);
    await user.click(screen.getByRole("button", { name: "Remove the filter Project Payments" }));
    expect(paneNames()).toEqual(["Cart page", "Button color", "VAT rules"]);
  });

  it("creates an agent from the page and asks for its message field", async () => {
    let created: Feature;
    const discarded = vi.fn();
    server.use(
      http.post(`${API_BASE_URL}/api/features`, () => {
        created = { ...feature(9, "", 2), status: "provisional" };
        return HttpResponse.json({ id: 9 });
      }),
      http.get(`${API_BASE_URL}/api/features/9`, () => HttpResponse.json(created)),
      http.post(`${API_BASE_URL}/api/features/9/discard-empty`, () => {
        discarded();
        return HttpResponse.json({ discarded: true });
      }),
    );
    const { user, unmount } = await open({ 1: "working" });
    await user.click(screen.getByRole("button", { name: "Add an agent" }));
    await user.click(await screen.findByRole("option", { name: "Payments" }));
    await waitFor(() => expect(paneNames()).toContain("New conversation"));
    const field = (): HTMLElement => within(pane("New conversation")).getByRole("textbox");
    expect(field()).toHaveAttribute("data-focus-asked", "agent");
    // Later on it is a pane like the others: it doesn't take the keyboard back.
    await user.click(within(pane("Cart page")).getByRole("textbox"));
    expect(field()).not.toHaveAttribute("data-focus-asked");
    // Nothing was written in it: it goes with the page.
    unmount();
    await waitFor(() => expect(discarded).toHaveBeenCalledOnce(), { timeout: 3_000 });
  });

  it("answers to the keyboard: next pane, next agent that waits, enlarge", async () => {
    await open({ 1: "working", 2: "working", 3: "waiting" });
    // Opening the page takes the focus without reading anything.
    expect(document.activeElement).toHaveAttribute("data-agents-strip");
    act(() => useAgentsViewStore.getState().activate(1));
    press("ArrowRight", "ArrowRight");
    await waitFor(() => expect(document.activeElement).toBe(pane("Button color")));
    press("n", "KeyN");
    await waitFor(() => expect(document.activeElement).toBe(pane("VAT rules")));
    press("z", "KeyZ");
    expect(useAgentsViewStore.getState().zoomedId).toBe(3);
    fireEvent.keyDown(pane("VAT rules"), { key: "Escape", code: "Escape" });
    expect(useAgentsViewStore.getState().zoomedId).toBeNull();
  });

  it("refreshes with either chord: reads the lists again and takes off what is finished", async () => {
    let reads = 0;
    server.use(
      http.get(`${API_BASE_URL}/api/features/active`, () => {
        reads += 1;
        return HttpResponse.json(features);
      }),
    );
    await open({ 1: "working", 2: "working" });
    act(() => setStates({ 2: "working" }));
    press("r", "KeyR", { altKey: false });
    expect(paneNames()).toEqual(["Button color"]);
    await waitFor(() => expect(reads).toBe(2));
    // Nothing to take off: it says that the page is up to date.
    press("R", "KeyR", { altKey: false, shiftKey: true });
    await waitFor(() => expect(reads).toBe(3));
    expect(mocks.toast.promise).toHaveBeenCalledTimes(1);
  });

  it("leaves the plain chord to a pane whose browser is in front", async () => {
    await open({ 1: "working", 2: "working" });
    act(() => {
      setStates({ 2: "working" });
      useAgentsViewStore.getState().activate(2);
      activateFeatureTab(-2, "browser");
    });
    press("r", "KeyR", { altKey: false });
    expect(paneNames()).toHaveLength(2);
    press("R", "KeyR", { altKey: false, shiftKey: true });
    expect(paneNames()).toEqual(["Button color"]);
  });

  it("opens the active conversation from the keyboard, except from a file's symbols", async () => {
    await open({ 1: "working", 2: "working" });
    act(() => useAgentsViewStore.getState().activate(2));
    const keys = { key: "o", code: "KeyO", metaKey: true, shiftKey: true };
    const file = document.createElement("div");
    file.className = "cm-editor";
    pane("Button color").append(file);
    fireEvent.keyDown(file, keys);
    expect(mocks.navigate).not.toHaveBeenCalled();
    fireEvent.keyDown(pane("Button color"), keys);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/ws-session/$sessionId",
      params: { sessionId: "ws-feature-2" },
      search: { cwd: "/Shop", featureId: 2, projectId: 1 },
    });
  });

  it("says when the messages could not be searched, instead of finding nobody", async () => {
    server.use(
      http.get(`${API_BASE_URL}/api/search/messages`, () =>
        HttpResponse.json({ error: "Index is rebuilding" }, { status: 400 }),
      ),
    );
    await open({ 1: "working" });
    act(() =>
      useAgentsViewStore.getState().setFilter({ chips: [{ key: "text", value: "refund" }] }),
    );
    expect(await screen.findByText("Index is rebuilding")).toBeInTheDocument();
    expect(screen.queryByText("No agent matches this filter")).toBeNull();
  });

  it("tells the app which conversation is in use, only while it is open", async () => {
    const { unmount, user } = await open({ 1: "working", 2: "working" });
    await user.click(within(pane("Button color")).getByRole("textbox"));
    expect(isPaneInUse(2)).toBe(true);
    expect(isPaneInUse(1)).toBe(false);
    unmount();
    expect(isPaneInUse(2)).toBe(false);
  });

  it("says that agents come by themselves when nobody works", async () => {
    setStates({});
    const { user } = render(<AgentsView />);
    expect(await screen.findByText("No agent is working")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: /Add an agent/ }).at(-1)!);
    expect(await screen.findByPlaceholderText("Search a project or an agent")).toBeInTheDocument();
  });

  it("offers to try again when the list could not load", async () => {
    server.use(
      http.get(`${API_BASE_URL}/api/features/active`, () =>
        HttpResponse.json({ error: "Database is locked" }, { status: 500 }),
      ),
    );
    setStates({});
    const { user } = render(<AgentsView />);
    expect(await screen.findByText("Could not load the agents")).toBeInTheDocument();
    server.use(http.get(`${API_BASE_URL}/api/features/active`, () => HttpResponse.json(features)));
    act(() => setStates({ 1: "working" }));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(paneNames()).toEqual(["Cart page"]));
  });
});
