import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@/test-utils";
import { PromptBarActions } from "./PromptBarActions";

const base = {
  onAddFiles: vi.fn(),
  inputsDisabled: false,
  onStop: vi.fn(),
  onSend: vi.fn(),
  canSend: true,
  sending: false,
  showSendButton: true,
};

describe("PromptBarActions", () => {
  it.each([
    [{ isRunning: false }, "Send message", /^Send message/],
    [{ isRunning: true }, "Steer the agent with this message", /reads it at its next step/],
    [
      { isRunning: true, queuesOnEnter: true, onQueue: vi.fn() },
      "Queue this message for after the turn",
      /when the turn ends/,
    ],
  ])("names Enter in the tooltip of its main button (%o)", async (props, name, hint) => {
    const { user } = render(<PromptBarActions {...base} {...props} />);
    const button = screen.getByRole("button", { name });
    // Beyond its name, what the button will do reaches assistive tech too.
    if (props.isRunning) expect(button).toHaveAccessibleDescription(hint);
    await user.hover(button);
    await screen.findByRole("tooltip", { name: `${name} tooltip` });
    const bubble = document.querySelector('[data-slot="tooltip-content"]');
    expect(bubble).toHaveTextContent(hint);
    expect(bubble?.querySelector("kbd")).not.toBeNull();
  });

  it("sends when idle", () => {
    render(<PromptBarActions {...base} isRunning={false} />);
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Stop agent" })).not.toBeInTheDocument();
  });

  it("steers beside a square Stop while the agent works", async () => {
    const onSend = vi.fn();
    const { user } = render(<PromptBarActions {...base} isRunning onSend={onSend} />);
    expect(screen.getByRole("button", { name: "Stop agent" })).toHaveTextContent("Stop");
    await user.click(screen.getByRole("button", { name: "Steer the agent with this message" }));
    expect(onSend).toHaveBeenCalled();
  });

  it("queues instead when the provider can't take mid-turn prompts", async () => {
    const onQueue = vi.fn();
    const onSend = vi.fn();
    const { user } = render(
      <PromptBarActions {...base} isRunning onSend={onSend} onQueue={onQueue} queuesOnEnter />,
    );
    await user.click(screen.getByRole("button", { name: "Queue this message for after the turn" }));
    expect(onQueue).toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("queues for an offline machine picked for the first prompt", async () => {
    const onSend = vi.fn();
    const { user } = render(
      <PromptBarActions {...base} isRunning={false} onSend={onSend} queueFor="devbox" />,
    );
    const queue = screen.getByRole("button", { name: "Queue for devbox" });
    expect(queue).toHaveTextContent("Queue for devbox");
    expect(queue).toHaveAttribute("data-queue-for", "devbox");
    await user.click(queue);
    expect(onSend).toHaveBeenCalled();
  });
});
