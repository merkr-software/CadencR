import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SessionReplyStatus } from "@/lib/session-reply";
import { RemoteSessionReplyBlock } from "./RemoteSessionReplyBlock";

vi.mock("@/lib/mesh/remote-conversation-route", () => ({
  useOpenRemoteConversation: () => vi.fn(),
}));

function renderReply(status: SessionReplyStatus, body: string): HTMLElement {
  const { container } = render(
    <RemoteSessionReplyBlock
      reply={{
        nodeId: "7a28576e-2445-43c4-8985-ffb42d503576",
        machineName: "Linux box",
        sessionUuid: "c86f71b8-2556-40e3-8e78-b4141f235850",
        conversationUuid: "02e3e8c0-a3d7-49a5-8a71-f00b4a25ec34",
        title: "Report on B",
        status,
        body,
      }}
    />,
  );
  return container;
}

describe("RemoteSessionReplyBlock", () => {
  it("does not mark a partial update from another machine as completed", () => {
    const container = renderReply("waiting", "Still waiting for the background shell");

    expect(screen.getByLabelText("Session on Linux box replied")).toBeInTheDocument();
    expect(screen.getByText("Still waiting for the background shell")).toBeInTheDocument();
    expect(screen.queryByText("completed")).toBeNull();
    expect(container.querySelector("[data-reply-status]")).toHaveAttribute(
      "data-reply-status",
      "waiting",
    );
  });

  it("marks a final reply completed", () => {
    const container = renderReply("completed", "FINAL-REPORT");

    expect(screen.getByLabelText("Session on Linux box completed")).toBeInTheDocument();
    expect(container.querySelector("[data-reply-status]")).toHaveAttribute(
      "data-reply-status",
      "completed",
    );
  });

  it("names a session the user stopped, without a success mark", () => {
    const container = renderReply("stopped", "Stopped before it answered");

    expect(screen.getByLabelText("Session on Linux box stopped")).toBeInTheDocument();
    expect(container.querySelector("[data-reply-status]")).toHaveAttribute(
      "data-reply-status",
      "stopped",
    );
  });
});
