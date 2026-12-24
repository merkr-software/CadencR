import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@/test-utils";
import { HighlightedCode } from "./HighlightedCode";
import { __highlightLoaderTestHelpers } from "./highlight-loader";
import { highlightCode } from "./highlight-cache";

describe("HighlightedCode lazy syntax highlighting", () => {
  afterEach(() => {
    __highlightLoaderTestHelpers.reset();
  });

  it("shows a visible loading state with raw code until the highlighter chunk resolves, then highlights synchronously", async () => {
    let resolveChunk!: (mod: { highlightCode: typeof highlightCode }) => void;
    const importer = vi.fn(
      () =>
        new Promise<{ highlightCode: typeof highlightCode }>((resolve) => {
          resolveChunk = resolve;
        }),
    );
    __highlightLoaderTestHelpers.reset(importer);

    const { container, unmount } = render(
      <HighlightedCode language="typescript" code="const x = 1;" />,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Highlighting…");
    // Out of the flow: its leaving must not move what is around the block.
    expect(screen.getByRole("status")).toHaveClass("absolute");
    expect(screen.getByRole("status").parentElement).toHaveClass("h-0");
    expect(container.querySelector("code.hljs")).toHaveAttribute("aria-busy", "true");
    expect(container.querySelector("code.hljs")).toHaveTextContent("const x = 1;");

    await act(async () => {
      resolveChunk({ highlightCode });
    });

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(container.querySelector("code.hljs")).not.toHaveAttribute("aria-busy");
    expect(container.querySelector("code.hljs .hljs-keyword")).toHaveTextContent("const");

    unmount();
    render(<HighlightedCode language="typescript" code="const y = 2;" />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it("surfaces a retryable error without hiding raw code when loading fails", async () => {
    const importer = vi
      .fn<() => Promise<{ highlightCode: typeof highlightCode }>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ highlightCode });
    __highlightLoaderTestHelpers.reset(importer);

    const { user, container } = render(
      <HighlightedCode language="typescript" code="const ok = true;" />,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load syntax highlighting.",
    );
    expect(container.querySelector("code.hljs")).toHaveTextContent("const ok = true;");

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(container.querySelector("code.hljs .hljs-keyword")).toHaveTextContent("const");
  });
});
