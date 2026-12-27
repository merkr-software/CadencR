import { act, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const blockRenders = vi.hoisted(() => vi.fn());
vi.mock("./DiffFileBlock", () => ({
  DiffFileBlock: ({ file, isVisible }: { file: { file: string }; isVisible: boolean }) => {
    blockRenders(file.file);
    return <p data-testid={`block-${file.file}`}>{isVisible ? "visible" : "off screen"}</p>;
  },
}));

import { DiffRow } from "./DiffRow";

/** Lets the test say which elements are near the screen. */
function stubObserver(): (element: Element | null, isIntersecting: boolean) => void {
  const callbacks: IntersectionObserverCallback[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(callback);
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
  return (target, isIntersecting) => {
    const entries = [{ target, isIntersecting } as IntersectionObserverEntry];
    act(() => {
      for (const callback of callbacks) callback(entries, {} as IntersectionObserver);
    });
  };
}

const row = (path: string) =>
  ({
    scrollRef: { current: null },
    file: { file: path, status: "M", additions: 1, deletions: 0 },
    isCollapsed: false,
  }) as unknown as ComponentProps<typeof DiffRow>;

describe("DiffRow", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    blockRenders.mockClear();
  });

  it("mounts a file's block only once it comes near the screen, then keeps it", () => {
    const report = stubObserver();
    const paths = Array.from({ length: 200 }, (_, index) => `src/file-${index}.ts`);
    const { container } = render(
      <>
        {paths.map((path) => (
          <DiffRow key={path} {...row(path)} />
        ))}
      </>,
    );
    // Every file is there to scroll to, by name, without its block.
    expect(container.querySelectorAll("[data-file]")).toHaveLength(200);
    expect(screen.getByText("src/file-199.ts")).toBeInTheDocument();
    expect(blockRenders).not.toHaveBeenCalled();
    // The browser skips the names off screen, not the blocks: a block's height
    // changes while it is away (its diff loads, a comment grows).
    expect(container.querySelectorAll(".deferred-paint")).toHaveLength(200);

    const target = container.querySelector('[data-file="src/file-150.ts"]');
    report(target, true);
    expect(screen.getByTestId("block-src/file-150.ts")).toHaveTextContent("visible");
    expect(new Set(blockRenders.mock.calls.flat())).toEqual(new Set(["src/file-150.ts"]));

    expect(target).not.toHaveClass("deferred-paint");

    // It may hold a comment being written: scrolling away must not drop it.
    report(target, false);
    expect(screen.getByTestId("block-src/file-150.ts")).toHaveTextContent("off screen");
  });
});
