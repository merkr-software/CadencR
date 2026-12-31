import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@/api/generated";
import { currentGrid } from "@/stores/agents-view-types";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { useSessionStatusStore, type SessionStatusEntry } from "@/stores/session-status-store";
import { createMockApiFeature } from "@/test-fixtures";
import { API_BASE_URL, server } from "@/test/msw-server";
import { act, fireEvent, render, screen, waitFor, within } from "@/test-utils";
import { AgentsView } from "../AgentsView";

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), { info: vi.fn(), error: vi.fn(), promise: vi.fn() }),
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
vi.mock("@/components/WebSocketSessionFeatureBlock", () => ({
  WebSocketSessionFeatureBlock: () => <textarea aria-label="Message" />,
}));

const projects: Project[] = ["Shop", "Docs"].map((name, index) => ({
  id: index + 1,
  name,
  path: `/${name}`,
  created_at: "2026-01-01T00:00:00Z",
  path_missing: false,
}));

function feature(id: number, title: string, projectId = 1, spawnedBy?: number): Feature {
  return createMockApiFeature({
    id,
    title,
    project_id: projectId,
    spawned_by_feature_id: spawnedBy ?? null,
  });
}

const FEATURES = [
  feature(1, "Currencies"),
  feature(2, "Exchange rates", 1, 1),
  feature(3, "Invoices", 1, 1),
  feature(4, "Home page", 2),
  feature(5, "Glossary", 2),
];

const initialView = useAgentsViewStore.getState();
const grid = () => currentGrid(useAgentsViewStore.getState());
const lastUndo = (): void => {
  const [, options] = mocks.toast.mock.calls.at(-1) as [string, { action: { onClick(): void } }];
  act(() => options.action.onClick());
};

function setWorking(...ids: number[]): void {
  const bySession = Object.fromEntries(
    ids.map((featureId) => [
      `ws-feature-${featureId}`,
      { status: "agent", kind: null, featureId, seq: 1 } as SessionStatusEntry,
    ]),
  );
  useSessionStatusStore.setState({ bySession, hasSnapshot: true });
}

/** The page on a new grid, being composed; 1, 2 and 4 are at work. */
async function compose() {
  setWorking(1, 2, 4);
  const view = render(<AgentsView />);
  await screen.findByRole("region", { name: "Currencies" });
  await view.user.click(screen.getByRole("button", { name: "New grid" }));
  return view;
}

const row = (name: RegExp): HTMLElement => screen.getByRole("row", { name });
const search = (): HTMLElement =>
  screen.getByRole("combobox", { name: "Find agents to put in the grid" });
const cards = (): (string | null)[] =>
  screen.queryAllByRole("article").map((card) => card.getAttribute("aria-label"));
const name = (): HTMLElement => screen.getByRole("textbox", { name: "Name of the grid" });
const card = (name: string): HTMLElement => screen.getByRole("article", { name });
const tab = (name: RegExp): HTMLElement => screen.getByRole("radio", { name });
const pressOnPage = (key: string, code: string, extra: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key,
    code,
    metaKey: true,
    altKey: true,
    ...extra,
  });
};

/** Drag one with the mouse over `target`, then let it go there, or give up with Escape first. */
async function drag(
  from: HTMLElement,
  target: Element,
  end: "drop" | "escape" = "drop",
): Promise<void> {
  from.setPointerCapture = () => undefined;
  document.elementFromPoint = () => target;
  const at = (x: number) => ({ pointerType: "mouse", button: 0, clientX: x, clientY: x });
  fireEvent.pointerDown(from, at(0));
  fireEvent.pointerMove(window, at(40));
  if (end === "escape") {
    fireEvent.keyDown(window, { key: "Escape" });
    // The button is released long after the key.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  }
  fireEvent.pointerUp(window, at(40));
  // The browser ends it with a click on what it started from.
  fireEvent.click(from);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe("AgentsComposer", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    useAgentsViewStore.setState(initialView, true);
    server.use(
      http.get(`${API_BASE_URL}/api/features/active`, () => HttpResponse.json(FEATURES)),
      http.get(`${API_BASE_URL}/api/projects`, () => HttpResponse.json(projects)),
      http.get(`${API_BASE_URL}/api/features/:id/settings`, () => HttpResponse.json([])),
      http.get(`${API_BASE_URL}/api/features/:id/row-summary`, () => HttpResponse.json({})),
      http.get(`${API_BASE_URL}/api/workspace/settings`, () => HttpResponse.json([])),
      http.get(`${API_BASE_URL}/api/workspace/settings/:key`, () =>
        HttpResponse.json({ value: null }),
      ),
    );
  });

  it("opens on the list of every agent, by mission, ready to type", async () => {
    await compose();
    expect(document.activeElement).toBe(search());
    expect(row(/^Currencies 3/)).toBeInTheDocument();
    expect(row(/^Outside missions 2/)).toBeInTheDocument();
    // The conversations are not loaded meanwhile.
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  it("puts an agent in the grid with a click, and takes it off with another", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    expect(cards()).toEqual(["Glossary"]);
    expect(grid()).toMatchObject({ name: "Glossary", picked: [5] });
    expect(row(/^Glossary/)).toHaveAttribute("aria-selected", "true");
    await user.click(row(/^Glossary/));
    expect(cards()).toEqual([]);
    lastUndo();
    expect(cards()).toEqual(["Glossary"]);
  });

  it("follows a mission: its agents at work come now, its next ones by themselves", async () => {
    const { user } = await compose();
    await user.click(within(row(/^Currencies 3/)).getByRole("button", { name: "Follow" }));
    expect(cards()).toEqual(["Currencies", "Exchange rates"]);
    expect(grid()).toMatchObject({ name: "Currencies", picked: [] });
    act(() => setWorking(1, 2, 3, 4));
    expect(cards()).toEqual(["Currencies", "Exchange rates", "Invoices"]);

    await user.click(screen.getByRole("button", { name: "Stop following “Currencies”" }));
    expect(cards()).toEqual([]);
    lastUndo();
    expect(cards()).toHaveLength(3);
  });

  it("adds a whole group at once, those at rest included", async () => {
    const { user } = await compose();
    const header = (): HTMLElement => row(/^Currencies 3/);
    await user.click(within(header()).getByRole("button", { name: "Add all" }));
    expect(grid().picked).toEqual([1, 3, 2]);
    await user.click(within(header()).getByRole("button", { name: "Remove all" }));
    expect(grid().screen).toEqual([]);
  });

  it("is used from the keyboard: find, pick, pick all, clear, go back", async () => {
    const { user } = await compose();
    await user.keyboard("home{Enter}");
    expect(grid().picked).toEqual([4]);
    await user.clear(search());
    await user.keyboard("docs{Shift>}{Enter}{/Shift}");
    expect(grid().picked).toEqual([4, 5]);
    await user.keyboard("{Escape}");
    expect(search()).toHaveValue("");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(grid().picked).toEqual([4, 5, 1]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox", { name: /put in the grid/ })).toBeNull();
    expect(await screen.findByRole("region", { name: "Glossary" })).toBeInTheDocument();
  });

  it("follows a search that finds nobody yet", async () => {
    const { user } = await compose();
    await user.keyboard("refund");
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("No open agent matches.");
    await user.click(screen.getByRole("button", { name: "Follow" }));
    expect(grid().follows).toEqual([{ name: "“refund”", chips: [], words: "refund" }]);
  });

  it("starts from a proposed grid", async () => {
    const { user } = await compose();
    await user.click(screen.getByRole("button", { name: /^Outside missions Those/ }));
    expect(grid()).toMatchObject({ name: "Outside missions", screen: [4] });
  });

  it("starts from a proposed grid under the name already typed", async () => {
    const { user } = await compose();
    await user.type(name(), "Release");
    await user.click(screen.getByRole("button", { name: /^Outside missions Those/ }));
    expect(grid()).toMatchObject({ name: "Release", isAutoNamed: false, screen: [4] });
  });

  it("is done with the name once the user picks an agent", async () => {
    const { user } = await compose();
    await user.type(name(), "  Release ");
    await user.click(row(/^Glossary/));
    expect(grid().name).toBe("Release");
    expect(document.activeElement).toBe(search());
  });

  it("keeps the name the user types, and numbers it when another grid has it", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    await user.clear(name());
    await user.type(name(), "Words{Enter}");
    await user.click(row(/^Home page/));
    expect(grid()).toMatchObject({ name: "Words", isAutoNamed: false });

    await user.click(screen.getByRole("button", { name: "New grid" }));
    await user.click(row(/^Glossary/));
    await user.clear(name());
    await user.type(name(), "Words{Enter}");
    expect(grid().name).toBe("Words 2");
  });

  it("changes nothing of the first grid but who is on it", async () => {
    const { user } = await compose();
    await user.click(tab(/^Active/));
    expect(screen.queryByRole("textbox", { name: "Name of the grid" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete this grid" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    await user.click(row(/^Glossary/));
    expect(cards()).toEqual(["Currencies", "Exchange rates", "Home page", "Glossary"]);
  });

  it("deletes a grid and brings it back, without touching its agents", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    await user.click(screen.getByRole("button", { name: "Delete this grid" }));
    expect(tab(/^Active/)).toBeChecked();
    expect(screen.queryByRole("radio", { name: /^Glossary/ })).toBeNull();
    lastUndo();
    expect(tab(/^Glossary/)).toBeChecked();
  });

  it("switches grids from the keyboard, and starts and ends composing", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    pressOnPage("ç", "KeyC");
    await screen.findByRole("region", { name: "Glossary" });
    pressOnPage("¡", "Digit1");
    expect(tab(/^Active/)).toBeChecked();
    pressOnPage("™", "Digit2");
    expect(tab(/^Glossary/)).toBeChecked();
    pressOnPage("ç", "KeyC");
    // Held down, it doesn't go back and forth.
    pressOnPage("ç", "KeyC", { repeat: true });
    expect(cards()).toEqual(["Glossary"]);
    fireEvent.keyDown(document.body, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(cards()).toEqual([]));
  });

  it("puts agents at their places with the mouse, from the list and on the plan", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    await user.click(row(/^Home page/));
    await drag(row(/^Invoices/), card("Home page"));
    expect(cards()).toEqual(["Glossary", "Invoices", "Home page"]);
    await drag(card("Glossary"), card("Home page"));
    expect(cards()).toEqual(["Home page", "Invoices", "Glossary"]);
    await drag(card("Home page"), document.querySelector("[data-composer-plan]")!);
    expect(cards()).toEqual(["Invoices", "Glossary", "Home page"]);
    await drag(card("Glossary"), document.querySelector("[data-composer-list]")!);
    expect(cards()).toEqual(["Invoices", "Home page"]);
  });

  it("adds an agent to another grid on its tab, and undoes only that", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    await drag(row(/^Invoices/), tab(/^Active/));
    const active = () => useAgentsViewStore.getState().grids[0];
    expect(active().screen).toContain(3);
    expect(cards()).toEqual(["Glossary"]);
    lastUndo();
    expect(active().screen).toEqual([1, 2, 4]);
    expect(cards()).toEqual(["Glossary"]);
  });

  it("changes nothing when Escape gives up a drag, not even with the click that ends it", async () => {
    const { user } = await compose();
    await user.click(row(/^Glossary/));
    await drag(row(/^Invoices/), card("Glossary"), "escape");
    expect(cards()).toEqual(["Glossary"]);
    await user.click(row(/^Invoices/));
    expect(cards()).toEqual(["Glossary", "Invoices"]);
  });

  it("undoes a group taken off without undoing what was picked since", async () => {
    const { user } = await compose();
    const header = (): HTMLElement => row(/^Currencies 3/);
    await user.click(within(header()).getByRole("button", { name: "Add all" }));
    await user.click(within(header()).getByRole("button", { name: "Remove all" }));
    await user.click(row(/^Glossary/));
    lastUndo();
    expect(cards()).toEqual(["Currencies", "Invoices", "Exchange rates", "Glossary"]);
    expect(grid().name).toBe("My selection");
  });

  it("keeps the focus on the page as grids are filled, deleted and left", async () => {
    const { user } = await compose();
    await user.click(screen.getByRole("button", { name: /^Outside missions Those/ }));
    expect(document.activeElement).toBe(search());
    await user.click(screen.getByRole("button", { name: "Delete this grid" }));
    const pane = (name: string): HTMLElement => screen.getByRole("region", { name });
    await waitFor(() => expect(document.activeElement).toBe(pane("Currencies")));

    // The pane in use is taken off: the first of the others takes the focus.
    pressOnPage("ç", "KeyC");
    await user.click(row(/^Currencies(?! 3)/));
    expect(document.activeElement).toBe(search());
    pressOnPage("ç", "KeyC");
    await waitFor(() => expect(document.activeElement).toBe(pane("Exchange rates")));
  });

  it("closes the menus of the page for good", async () => {
    const { user } = await compose();
    await user.keyboard("{Escape}");
    await user.click(await screen.findByRole("button", { name: "Add an agent" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    pressOnPage("ç", "KeyC");
    pressOnPage("ç", "KeyC");
    await screen.findByRole("button", { name: "Add an agent" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says how each agent came", async () => {
    const { user } = await compose();
    await user.click(tab(/^Active/));
    await user.click(row(/^Glossary/));
    const titleOf = (name: RegExp) => row(name).getAttribute("title");
    expect(titleOf(/^Home page/)).toContain("it came by itself");
    expect(titleOf(/^Glossary/)).toContain("you picked it");
  });

  it("waits for the agents before it lets anyone change the grid", async () => {
    server.use(
      http.get(`${API_BASE_URL}/api/features/active`, () =>
        HttpResponse.json({ error: "The list is locked" }, { status: 400 }),
      ),
    );
    setWorking();
    const id = useAgentsViewStore.getState().createGrid({ name: "Kept", screen: [1], picked: [1] });
    render(<AgentsView />);
    act(() => useAgentsViewStore.getState().startComposing());
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the agents");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(grid()).toMatchObject({ id, screen: [1], picked: [1] });
  });
});
