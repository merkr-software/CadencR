import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ThinkingBlock, thinkingPreview } from "./ThinkingBlock";

describe("ThinkingBlock", () => {
  it("renders the reasoning under a Thinking header", () => {
    render(<ThinkingBlock content="Weighing two approaches" />);

    expect(screen.getByRole("button", { name: /thinking/i })).toBeInTheDocument();
    expect(screen.getByText("Weighing two approaches")).toBeInTheDocument();
  });

  it("puts a halo under the label while it streams, and names the button once", () => {
    const { container, rerender } = render(<ThinkingBlock content="Weighing" isStreaming />);
    const halos = container.querySelectorAll(".thinking-glow > .thinking-halo[aria-hidden]");

    expect(halos).toHaveLength(2);
    expect(halos[0]).toHaveAttribute("data-text", "Thinking");
    expect(screen.getByRole("button", { name: "Thinking" })).toBeInTheDocument();

    rerender(<ThinkingBlock content="Weighing" />);
    expect(container.querySelector(".thinking-halo")).toBeNull();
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
