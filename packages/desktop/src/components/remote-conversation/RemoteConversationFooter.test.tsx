import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import { RemoteConversationFooter, type RemoteGate } from "./RemoteConversationFooter";

const NO_GATE: RemoteGate = { questions: [], permission: null, planApproval: null };

describe("RemoteConversationFooter", () => {
  it("says which machine runs the conversation, in place of the composer", () => {
    render(
      <RemoteConversationFooter
        machineName="devbox-01"
        waiting={false}
        offline={false}
        gate={NO_GATE}
      />,
    );
    expect(screen.getByText("Conversation on devbox-01")).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("shows what the agent waits on, read only", () => {
    render(
      <RemoteConversationFooter
        machineName="devbox-01"
        waiting
        offline={false}
        gate={{ ...NO_GATE, questions: [{ question: "Ship it?" }] }}
      />,
    );
    expect(screen.getByText("Waiting for an answer on devbox-01")).toBeInTheDocument();
    expect(screen.getByText("Ship it?")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("marks the transcript as last received while the machine is offline", () => {
    render(<RemoteConversationFooter machineName="devbox-01" waiting offline gate={NO_GATE} />);
    expect(screen.getByText("devbox-01 is offline")).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for an answer/)).not.toBeInTheDocument();
  });
});
