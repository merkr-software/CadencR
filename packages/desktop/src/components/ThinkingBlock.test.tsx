import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ThinkingBlock, thinkingPreview } from "./ThinkingBlock";

describe("ThinkingBlock", () => {
  it("renders the reasoning under a Thinking header", () => {
    render(<ThinkingBlock content="Weighing two approaches" />);

    expect(screen.getByRole("button", { name: /thinking/i })).toBeInTheDocument();
    expect(screen.getByText("Weighing two approaches")).toBeInTheDocument();
  });

  it("renders nothing for empty reasoning", () => {
    const { container } = render(<ThinkingBlock content="   " />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe("thinkingPreview", () => {
  it("uses the first non-empty line without markdown markers", () => {
    expect(thinkingPreview("\n\n## Clarifying the request\nmore")).toBe("Clarifying the request");
  });
});
