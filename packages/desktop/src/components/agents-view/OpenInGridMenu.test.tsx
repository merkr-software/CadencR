import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";
import type { Feature } from "@/api/generated";
import { ContextMenu, ContextMenuContent } from "@/components/ui/context-menu";
import { useAgentsViewStore } from "@/stores/agents-view-store";
import { createMockApiFeature } from "@/test-fixtures";
import { OpenInGridMenu, useOpenProjectGrid } from "./OpenInGridMenu";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (load) => ({
  ...(await load<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const server = vi.hoisted(() => ({ features: [] as unknown[] }));
vi.mock("@/api/generated", async (load) => ({
  ...(await load<typeof import("@/api/generated")>()),
  useListActiveFeatures: () => ({ data: server.features }),
}));

function feature(id: number, title: string, parent: number | null = null): Feature {
  return createMockApiFeature({ id, title, spawned_by_feature_id: parent });
}

const start = useAgentsViewStore.getState();
const store = () => useAgentsViewStore.getState();
const shown = () => store().grids.find(({ id }) => id === store().gridId);

function openMenu(target: Feature): void {
  render(
    <ContextMenu open>
      <ContextMenuContent>
        <OpenInGridMenu feature={target} />
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.click(screen.getByText("Open in a grid"));
}

describe("the sidebar's Open in a grid", () => {
  beforeEach(() => {
    navigate.mockClear();
    useAgentsViewStore.setState(start, true);
    server.features = [];
  });

  it("starts a grid with an agent, named after it", () => {
    openMenu(feature(7, "Ship it"));

    fireEvent.click(screen.getByText("New grid"));

    expect(shown()).toMatchObject({ name: "Ship it", screen: [7], picked: [7], follows: [] });
    expect(navigate).toHaveBeenCalledWith({ to: "/agents" });
  });

  it("offers the mission of an agent another one launched, with its coordinator", () => {
    const lead = feature(1, "Checkout");
    const worker = feature(2, "Payment", 1);
    server.features = [lead, worker];
    openMenu(worker);

    fireEvent.click(screen.getByText("Its mission"));

    expect(shown()).toMatchObject({
      name: "Checkout",
      screen: [1, 2],
      picked: [1, 2],
      follows: [{ chips: [{ key: "mission", value: "1" }] }],
    });
  });

  it("opens the mission of an archived coordinator without it", () => {
    server.features = [feature(3, "Payment", 1), feature(2, "Cart", 1)];
    openMenu(feature(3, "Payment", 1));

    fireEvent.click(screen.getByText("Its mission"));

    expect(shown()).toMatchObject({ name: "Cart", picked: [3] });
  });

  it("offers no mission for an agent that works alone", () => {
    server.features = [feature(7, "Ship it")];
    openMenu(feature(7, "Ship it"));

    expect(screen.getByText("New grid")).toBeInTheDocument();
    expect(screen.queryByText("Its mission")).not.toBeInTheDocument();
  });

  it("adds the agent to a grid already made, and shows it", () => {
    store().createGrid({ name: "Release", isAutoNamed: false, screen: [3], picked: [3] });
    const release = store().gridId;
    store().showGrid(store().grids[0].id);
    openMenu(feature(7, "Ship it"));

    fireEvent.click(screen.getByText("Release"));

    expect(store().gridId).toBe(release);
    expect(shown()?.screen).toEqual([3, 7]);
    expect(navigate).toHaveBeenCalledWith({ to: "/agents" });
  });
});

describe("a project's Open in a grid", () => {
  beforeEach(() => {
    navigate.mockClear();
    useAgentsViewStore.setState(start, true);
  });

  function ProjectButton() {
    return <button onClick={useOpenProjectGrid({ id: 4, name: "Shop" }) ?? undefined}>open</button>;
  }

  it("makes a grid that follows the project, once", () => {
    render(<ProjectButton />);

    fireEvent.click(screen.getByText("open"));
    fireEvent.click(screen.getByText("open"));

    expect(store().grids.map(({ name }) => name)).toEqual(["", "Shop"]);
    expect(shown()?.follows).toEqual([
      { name: "Shop", chips: [{ key: "project", value: "4" }], words: "" },
    ]);
    expect(navigate).toHaveBeenCalledTimes(2);
  });
});
