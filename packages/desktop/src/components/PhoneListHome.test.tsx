import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, render } from "@/test-utils";
import { __resetInFlightApiForTests, trackInFlightApiRequest } from "@/api/in-flight";
import {
  CONVERSATION_VIEW_PREFETCH_MAX_WAIT_MS,
  CONVERSATION_VIEW_PREFETCH_TIMEOUT_MS,
  PhoneListHome,
} from "./PhoneListHome";

const mocks = vi.hoisted(() => ({
  projectsPending: false,
  prefetchAgentSession: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/api/generated", async (original) => ({
  ...(await original<object>()),
  useListProjects: () => ({ isPending: mocks.projectsPending }),
}));
vi.mock("@/components/lazy/agent-session-chunk", () => ({
  prefetchAgentSession: mocks.prefetchAgentSession,
}));
vi.mock("@/components/SidebarCollapsedChrome", () => ({ SidebarCollapsedChrome: () => null }));

const waitForIdle = (): void =>
  act(() => void vi.advanceTimersByTime(CONVERSATION_VIEW_PREFETCH_TIMEOUT_MS));

beforeEach(() => {
  vi.useFakeTimers();
  mocks.projectsPending = false;
  mocks.prefetchAgentSession.mockClear();
});
afterEach(() => {
  __resetInFlightApiForTests();
  vi.useRealTimers();
});

it("fetches the conversation view once, after the projects are in", () => {
  mocks.projectsPending = true;
  const { rerender } = render(<PhoneListHome />);
  waitForIdle();
  expect(mocks.prefetchAgentSession).not.toHaveBeenCalled();

  mocks.projectsPending = false;
  rerender(<PhoneListHome key="loaded" />);
  waitForIdle();
  waitForIdle();
  expect(mocks.prefetchAgentSession).toHaveBeenCalledTimes(1);
});

it("lets the list's own requests go first", () => {
  const finish = trackInFlightApiRequest();
  render(<PhoneListHome />);
  waitForIdle();
  expect(mocks.prefetchAgentSession).not.toHaveBeenCalled();

  act(() => finish());
  waitForIdle();
  expect(mocks.prefetchAgentSession).toHaveBeenCalledTimes(1);
});

it("stops waiting for a list that keeps asking for more", () => {
  trackInFlightApiRequest();
  render(<PhoneListHome />);
  act(() => void vi.advanceTimersByTime(CONVERSATION_VIEW_PREFETCH_MAX_WAIT_MS));
  expect(mocks.prefetchAgentSession).toHaveBeenCalledTimes(1);
});
