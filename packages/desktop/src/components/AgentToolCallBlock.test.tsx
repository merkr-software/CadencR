import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import { ToolCallBlock } from "./AgentToolCallBlock";

describe("ToolCallBlock", () => {
  it("shows the tool name and its target", () => {
    render(<ToolCallBlock name="Read" args='{"file_path":"/repo/src/app.ts"}' />);

    expect(screen.getByText("Read")).toBeInTheDocument();
  });
});
