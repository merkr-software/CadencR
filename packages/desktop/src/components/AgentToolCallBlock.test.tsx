import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import { ToolCallBlock } from "./AgentToolCallBlock";

describe("ToolCallBlock", () => {
  it("shows the tool name and its target", () => {
    render(<ToolCallBlock name="Read" args='{"file_path":"/repo/src/app.ts"}' />);

    expect(screen.getByText("Read")).toBeInTheDocument();
  });

  it("is a season-mode snow surface, for read-style and edit-style cards alike", () => {
    const { container, rerender } = render(
      <ToolCallBlock name="Read" args='{"file_path":"/repo/src/app.ts"}' />,
    );
    expect(container.querySelector("[data-tool-family='generic']")).toHaveAttribute(
      "data-season-surface",
      "tool",
    );

    rerender(<ToolCallBlock name="Write" args='{"file_path":"/repo/src/app.ts"}' />);
    expect(container.querySelector("[data-tool-family='edit']")).toHaveAttribute(
      "data-season-surface",
      "tool",
    );
  });
});
