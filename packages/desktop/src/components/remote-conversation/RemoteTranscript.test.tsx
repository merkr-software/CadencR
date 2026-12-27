import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry } from "@/stores/ws-session-types";
import type { AgentBlockData } from "@/types/agent-block";
import { RemoteTranscript } from "./RemoteTranscript";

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
    useWsSessionStore.setState((state) => {
      const { [SESSION]: _removed, ...sessions } = state.sessions;
      return { sessions };
    });
  });

  // A conversation just started there: its prompt lands after the route opened.
  it("shows the first prompt in the commit it lands in", () => {
    withBlocks([]);
    render(<RemoteTranscript sessionId={SESSION} status="agent" turnClock={null} />);
    act(() => withBlocks([{ id: "u1", type: "user_message", content: "Reply with pong" }]));

    expect(screen.getByText("Reply with pong")).toBeInTheDocument();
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
