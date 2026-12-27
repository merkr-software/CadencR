import { describe, expect, it } from "vitest";
import { render, screen } from "@/test-utils";
import { Markdown } from "@/components/Markdown";
import { MarkdownImageProvider, type MarkdownImageProps } from "@/components/markdown-image";

function Standing({ standing }: MarkdownImageProps) {
  return <i data-testid="image">{standing ?? "inline"}</i>;
}

describe("markStandaloneImages", () => {
  it.each([
    ["alone in its paragraph", "![a](a.png)", ["block"]],
    ["on its own line under words", "Before:\n![a](a.png)", ["block"]],
    ["side by side", "![a](a.png) ![b](b.png)", ["row", "row"]],
    ["one per line", "![a](a.png)\n![b](b.png)", ["block", "block"]],
    ["among words", "Click ![a](a.png) to start", ["inline"]],
    ["next to a styled word", "**New** ![a](a.png)", ["inline"]],
    ["in a link", "[![a](a.png)](https://example.com)", ["inline"]],
    ["in a table cell", "| A |\n| --- |\n| ![a](a.png) |", ["inline"]],
    ["in a tight list item", "- ![a](a.png)", ["block"]],
    ["in a list item, before a nested list", "- ![a](a.png)\n  - x", ["block"]],
    ["written as HTML", '<img src="a.png" alt="a" width="320">', ["block"]],
  ])("reads an image %s", (_where, markdown, expected) => {
    render(
      <MarkdownImageProvider value={Standing}>
        <Markdown content={markdown} />
      </MarkdownImageProvider>,
    );
    expect(screen.getAllByTestId("image").map((image) => image.textContent)).toEqual(expected);
  });
});
