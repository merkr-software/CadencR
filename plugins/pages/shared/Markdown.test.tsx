import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Markdown, parseBlocks } from "./Markdown";

afterEach(cleanup);

describe("Markdown", () => {
  it("splits headings, lists, quotes, code and paragraphs", () => {
    expect(parseBlocks("# T\na\nb\n\n- x\n- y\n1. z\n> q\n```sh\n# no\n```")).toEqual([
      { kind: "heading", text: "T" },
      { kind: "paragraph", text: "a\nb" },
      { kind: "list", ordered: false, items: ["x", "y"] },
      { kind: "list", ordered: true, items: ["z"] },
      { kind: "quote", text: "q" },
      { kind: "code", text: "# no" },
    ]);
  });

  it("shows HTML as text and loads no image", () => {
    const { container } = render(
      <Markdown
        source={'<img src=x onerror="1"> ![pixel](https://spy.test/p.png)'}
        open={vi.fn()}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror="1">');
    expect(screen.getByRole("button", { name: "pixel" })).toBeTruthy();
  });

  it("opens https links through Cadencr, and nothing else", () => {
    const open = vi.fn();
    render(
      <Markdown
        source="[doc](https://a.test/x) [no](javascript:alert(1)) http://plain.test"
        open={open}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "doc" }));
    expect(open).toHaveBeenCalledExactlyOnceWith("https://a.test/x");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("reads emphasis, and leaves file names and sums alone", () => {
    const { container } = render(
      <Markdown source="*a b* and _c_, not snake_case_name or 2 * 3 * 4" open={vi.fn()} />,
    );
    expect([...container.querySelectorAll("em")].map((em) => em.textContent)).toEqual(["a b", "c"]);
    expect(container.textContent).toBe("a b and c, not snake_case_name or 2 * 3 * 4");
  });

  it("keeps the end of a sentence out of a link", () => {
    render(<Markdown source="See https://a.test/x?y=1. Then stop." open={vi.fn()} />);
    expect(screen.getByRole("button", { name: "https://a.test/x?y=1" })).toBeTruthy();
  });

  it("reads a link's title as part of the link", () => {
    render(<Markdown source={'[doc](https://a.test/x "The doc")'} open={vi.fn()} />);
    expect(screen.getByRole("button", { name: "doc" })).toBeTruthy();
  });

  it.each(["- ", "# "])("stays quick on %j then blanks and a Unicode line break", (start) => {
    const source = `${start}${" ".repeat(65_000)}x\u2028y`;
    const started = performance.now();
    render(<Markdown source={source} open={vi.fn()} />);
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  // GitHub accepts a body this long from anyone. Unbounded, these take from
  // seconds to an hour.
  it.each(["[](https://a<", "[a](https://aaa", "[", "`", "**a", "*a ", "_a", "https://."])(
    "stays quick on %j repeated",
    (piece) => {
      const source = piece.repeat(Math.ceil(65_000 / piece.length));
      const started = performance.now();
      render(<Markdown source={source} open={vi.fn()} />);
      expect(performance.now() - started).toBeLessThan(1_500);
    },
  );
});
