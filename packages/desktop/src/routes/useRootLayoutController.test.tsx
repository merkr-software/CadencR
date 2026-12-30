import { expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { announceConversationOpened } from "@/lib/conversation-opened";
import { navigateToConversation } from "@/lib/conversation-route";
import { MobileDrawerRouteSync } from "./useRootLayoutController";

const mocks = vi.hoisted(() => ({
  location: { pathname: "/", search: {} as Record<string, unknown> },
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  useRouterState: ({ select }: { select: (state: typeof mocks) => unknown }) => select(mocks),
  useRouter: () => ({ state: mocks }),
}));

function mountSync() {
  const setOpen = vi.fn();
  let tick = 0;
  // The component is memoized: an extra prop stands in for the router subscription.
  const element = () => <MobileDrawerRouteSync setOpen={setOpen} {...{ tick: tick++ }} />;
  const view = render(element());
  return {
    setOpen,
    go: (pathname: string, search: Record<string, unknown>) => {
      mocks.location = { pathname, search };
      view.rerender(element());
      return setOpen.mock.calls.map(([open]) => open);
    },
  };
}

it("closes the drawer on a navigation, not on a search param that follows typing or focus", () => {
  const { setOpen, go } = mountSync();
  setOpen.mockClear();

  expect(go("/marketplace", {})).toEqual([false]);
  expect(go("/marketplace", { view: "updates" })).toEqual([false, false]);
  expect(go("/marketplace", { view: "updates", q: "anti" })).toHaveLength(2);
  expect(go("/ws-session/a", {})).toHaveLength(3);
  expect(go("/ws-session/a", { focusTab: "git" })).toHaveLength(3);
});

it("opens the list on the phone's home, not on a project asked for there", () => {
  mocks.location = { pathname: "/ws-session/a", search: {} };
  const { setOpen, go } = mountSync();
  setOpen.mockClear();

  expect(go("/", {})).toEqual([true]);
  expect(go("/", { projectId: 3 })).toEqual([true, false]);
});

it("closes the list when the conversation under it is opened again", () => {
  mocks.location = { pathname: "/ws-session/a", search: { featureId: 5, projectId: 1 } };
  const { setOpen } = mountSync();
  const navigate = vi.fn(() => Promise.resolve());
  setOpen.mockClear();

  // Another one closes it as its page arrives.
  navigateToConversation(navigate, 1, 6);
  expect(setOpen).not.toHaveBeenCalled();
  navigateToConversation(navigate, 1, 5);
  expect(setOpen).toHaveBeenCalledWith(false);

  mocks.location = { pathname: "/machines/node/conversations/far", search: {} };
  setOpen.mockClear();
  announceConversationOpened("near");
  expect(setOpen).not.toHaveBeenCalled();
  announceConversationOpened("far");
  expect(setOpen).toHaveBeenCalledWith(false);
});
