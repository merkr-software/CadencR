import { beforeEach, describe, expect, it } from "vitest";
import { act, render, screen } from "@/test-utils";
import { useWsSessionStore } from "@/stores/ws-session-store";
import { createSessionEntry, type SessionEntry } from "@/stores/ws-session-types";
import type { TurnLifecycle } from "@/stores/ws-turn-lifecycle";
import { AgentSessionProvider } from "./agent-session-context";
import { TurnProgressCursor } from "./TurnProgressCursor";

const REASON = "Claude Code is retrying: the Claude API is overloaded (attempt 2 of 10)";

function setHealth(streamHealth: SessionEntry["streamHealth"]): void {
  useWsSessionStore.setState({ sessions: { s1: { ...createSessionEntry(), streamHealth } } });
}

function renderCursor(lifecycle?: TurnLifecycle, onlyRetries = false) {
  return render(
    <AgentSessionProvider
      value={{
        wsSessionId: "s1",
        featureId: 1,
        sendPrompt: () => {},
        openModelPicker: () => {},
      }}
    >
      <TurnProgressCursor
        lifecycle={lifecycle}
        label="Working"
        clock={null}
        spaceAbove={24}
        onlyRetries={onlyRetries}
      />
    </AgentSessionProvider>,
  );
}

describe("TurnProgressCursor", () => {
  beforeEach(() => setHealth({ state: "ok" }));

  it("replaces the working line with the retry until the stream recovers", () => {
    renderCursor({ phase: "active" });
    expect(screen.getByText("Working")).toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    act(() => setHealth({ state: "degraded", reason: REASON }));
    expect(screen.getByRole("status")).toHaveTextContent(`Reconnecting…${REASON}`);
    expect(screen.queryByText("Working")).not.toBeInTheDocument();

    act(() => setHealth({ state: "ok" }));
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("Working")).toBeInTheDocument();
  });

  it("shows a retry announced after the turn failed", () => {
    renderCursor();
    expect(screen.queryByText("Working")).not.toBeInTheDocument();
    act(() => setHealth({ state: "degraded", reason: "Cadencr retries in 30 s" }));
    expect(screen.getByRole("status")).toHaveTextContent("Cadencr retries in 30 s");
  });

  it("leaves the working line to the launch graph but still shows a retry", () => {
    renderCursor({ phase: "active" }, true);
    expect(screen.queryByText("Working")).not.toBeInTheDocument();
    act(() => setHealth({ state: "degraded", reason: REASON }));
    expect(screen.getByRole("status")).toHaveTextContent(REASON);
  });
});
