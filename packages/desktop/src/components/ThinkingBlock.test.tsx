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

  it("is a season-mode snow surface — the whole box, not just the header", () => {
    render(<ThinkingBlock content="Weighing two approaches" />);

    const box = screen.getByRole("button", { name: /thinking/i }).closest("[data-season-surface]");
    expect(box).toHaveAttribute("data-season-surface", "thinking");
    // The surface is the bordered box that also contains the reasoning body.
    expect(box).toContainElement(screen.getByText("Weighing two approaches"));
  });

  it("keeps the same surface when collapsed, so its drift stays put", () => {
    render(<ThinkingBlock content="Weighing two approaches" expanded={false} />);

    const box = screen.getByRole("button", { name: /thinking/i }).closest("[data-season-surface]");
    expect(box).toHaveAttribute("data-season-surface", "thinking");
  });
});

describe("thinkingPreview", () => {
  it("uses the first non-empty line without markdown markers", () => {
    expect(thinkingPreview("\n\n## Clarifying the request\nmore")).toBe("Clarifying the request");
  });
});
