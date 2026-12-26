import { useEffect } from "react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoutedStage } from "@/components/app-stage/RoutedStage";
import { MarketplaceStage } from "./MarketplaceStage";

vi.mock("@/hooks/useIsMobile", () => ({ useIsMobile: () => false }));

/** The marketplace's routes in the app's stage; `mounts` counts each part's mounts. */
function openMarketplace(entry: string) {
  const mounts: string[] = [];
  function Mount({ name, children }: { name: string; children?: React.ReactNode }) {
    useEffect(() => {
      mounts.push(name);
    }, [name]);
    return (
      <div className="h-full" data-testid={name}>
        {children}
      </div>
    );
  }
  const root = createRootRoute({ component: () => <RoutedStage outlet={<Outlet />} /> });
  const layout = createRoute({
    getParentRoute: () => root,
    path: "/marketplace",
    component: () => (
      <Mount name="layout">
        <MarketplaceStage />
      </Mount>
    ),
  });
  const list = createRoute({
    getParentRoute: () => layout,
    path: "/",
    component: () => <Mount name="list" />,
  });
  const details = createRoute({
    getParentRoute: () => layout,
    path: "$kind/$id",
    component: () => <Mount name="details" />,
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/settings",
    component: () => <Mount name="settings" />,
  });
  const router = createRouter({
    routeTree: root.addChildren([layout.addChildren([list, details]), settings]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  render(<RouterProvider router={router as never} />);
  const go = (href: string) => act(() => router.history.push(href));
  const faded = (name: string) =>
    screen.getByTestId(name).parentElement?.className.includes("animate-in");
  return { mounts, go, faded };
}

afterEach(cleanup);

describe("MarketplaceStage", () => {
  it("keeps the marketplace's layout across its pages, each mounted anew", async () => {
    const { mounts, go } = openMarketplace("/marketplace");
    await screen.findByTestId("list");
    await go("/marketplace/page/one");
    await screen.findByTestId("details");
    await go("/marketplace/page/two");
    await go("/marketplace");
    await screen.findByTestId("list");
    expect(mounts.filter((name) => name === "layout")).toHaveLength(1);
    expect(mounts.filter((name) => name === "details")).toHaveLength(2);
    expect(mounts.filter((name) => name === "list")).toHaveLength(2);
    await go("/settings");
    await screen.findByTestId("settings");
    expect(screen.queryByTestId("layout")).not.toBeInTheDocument();
  });

  it("keeps the page on screen when only its search changes", async () => {
    const { mounts, go } = openMarketplace("/marketplace");
    await screen.findByTestId("list");
    await go("/marketplace?view=updates");
    expect(mounts).toEqual(["list", "layout"]);
  });

  it("fades in what follows the page it was entered on", async () => {
    const { go, faded } = openMarketplace("/settings");
    await screen.findByTestId("settings");
    await go("/marketplace");
    await screen.findByTestId("list");
    expect(faded("layout")).toBe(true);
    expect(faded("list")).toBe(false);
    await go("/marketplace/page/one");
    await screen.findByTestId("details");
    expect(faded("details")).toBe(true);
    await go("/marketplace");
    await screen.findByTestId("list");
    expect(faded("list")).toBe(true);
  });
});
