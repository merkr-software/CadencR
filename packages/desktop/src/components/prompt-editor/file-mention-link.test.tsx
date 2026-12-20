import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OpenDiffInEditorProvider } from "@/components/diff/OpenDiffInEditorContext";
import { Markdown } from "@/components/Markdown";

describe("a file mention in an agent's reply", () => {
  it.each([
    ["@src/components/composer/PromptEditor.tsx", "src/components/composer/PromptEditor.tsx"],
    ["@docs/README.md", "docs/README.md"],
  ])("opens %s at its path, and reads as written", (mention, path) => {
    const open = vi.fn();
    render(
      <OpenDiffInEditorProvider onOpenFileInEditor={open}>
        <Markdown content={`look at ${mention} please`} />
      </OpenDiffInEditorProvider>,
    );
    fireEvent.click(screen.getByText(mention));
    expect(open).toHaveBeenCalledExactlyOnceWith(path, undefined, undefined);
  });
});
