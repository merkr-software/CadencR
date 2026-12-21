import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { MobileDrawerRouteCloser } from "./useRootLayoutController";

const mocks = vi.hoisted(() => ({
  location: { pathname: "/", search: {} as Record<string, unknown> },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useRouterState: ({ select }: { select: (state: typeof mocks) => unknown }) => select(mocks),
}));

it("closes the drawer on a navigation, not on a search param that follows typing or focus", () => {
  const close = vi.fn();
  // The component is memoized: an extra prop stands in for the router subscription.
  const go = (pathname: string, search: Record<string, unknown>) => {
    mocks.location = { pathname, search };
    view.rerender(<MobileDrawerRouteCloser close={close} {...{ tick: tick++ }} />);
    return close.mock.calls.length;
  };
  let tick = 0;
  const view = render(<MobileDrawerRouteCloser close={close} />);
  close.mockClear();

  expect(go("/marketplace", {})).toBe(1);
  expect(go("/marketplace", { view: "updates" })).toBe(2);
  expect(go("/marketplace", { view: "updates", q: "anti" })).toBe(2);
  expect(go("/ws-session/a", {})).toBe(3);
  expect(go("/ws-session/a", { focusTab: "git" })).toBe(3);
});
