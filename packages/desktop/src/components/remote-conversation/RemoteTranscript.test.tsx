import type { ReactNode } from "react";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import type { AgentBlockData } from "@/types/agent-block";
import { RemoteTranscript } from "./RemoteTranscript";

const opened = vi.hoisted(() => ({ initialTopMostItemIndex: [] as unknown[] }));

// Virtuoso shows nothing before its animation frames (none run while the
// window is occluded): record how it is told to open, hand over its scroller
// and render no row, so only what paints in the mounting commit shows.
vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    initialTopMostItemIndex,
    scrollerRef,
  }: {
    initialTopMostItemIndex?: unknown;
    scrollerRef?: (element: HTMLElement | null) => void;
  }): ReactNode => {
    opened.initialTopMostItemIndex.push(initialTopMostItemIndex);
    return <div data-testid="virtuoso-mock" ref={scrollerRef} />;
  },
}));

// The transcript's display settings: their defaults.
vi.mock("@/hooks/useSetting", () => ({
  useSetting: () => ({ value: undefined, setValue: vi.fn(), isLoading: false }),
}));

const SESSION = "ws-remote-b35ed9c9-df1d-43e8-8d6c-7bd8666b6e7b-4";

function withBlocks(blocks: AgentBlockData[]): void {
  useWsSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [SESSION]: { ...createSessionEntry(), blocks, rootBlocks: blocks },
    },
  }));
}

describe("RemoteTranscript", () => {
  afterEach(() => {
    opened.initialTopMostItemIndex = [];
    useWsSessionStore.setState((state) => {
      const { [SESSION]: _removed, ...sessions } = state.sessions;
      return { sessions };
    });
  });

  // A conversation just started there: its prompt lands after the route opened.
  it("shows the first prompt as it lands, without waiting for the list's frames", () => {
    withBlocks([]);
    render(<RemoteTranscript sessionId={SESSION} status="agent" turnClock={null} />);
    act(() => withBlocks([{ id: "u1", type: "user_message", content: "Reply with pong" }]));

    expect(screen.getByText("Reply with pong")).toBeInTheDocument();
    // Opened on its top row: Virtuoso never hides it while it seeks the last one.
    expect(opened.initialTopMostItemIndex.at(-1)).toBeUndefined();
  });

  it("says why the agent there waits on its provider", () => {
    withBlocks([]);
    render(<RemoteTranscript sessionId={SESSION} status="agent" turnClock={null} />);
    act(() =>
      useWsSessionStore.setState((state) => ({
        sessions: {
          ...state.sessions,
          [SESSION]: {
            ...state.sessions[SESSION],
            streamHealth: { state: "degraded", reason: "Codex is retrying (attempt 2 of 5)" },
          },
        },
      })),
    );

    expect(screen.getByRole("status")).toHaveTextContent("Codex is retrying (attempt 2 of 5)");
  });
});
