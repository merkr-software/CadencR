// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Markdown } from "../src/markdown";

/** Everything is near the screen. */
class SeenAtOnce {
  constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(): void {
    this.report([{ isIntersecting: true }]);
  }
  disconnect(): void {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", SeenAtOnce);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const html = (content: string): HTMLElement => render(<Markdown content={content} />).container;

describe("what GitHub writes", () => {
  it("draws tables, nested lists, task lists and strikethrough", () => {
    const page = html(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n- x\n  - y\n    1. z\n\n- [x] done\n- [ ] todo\n\n~~old~~",
    );
    expect([...page.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual(["1", "2"]);
    expect(page.querySelector("ul ul ol li")?.textContent).toBe("z");
    const boxes = [...page.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.map((box) => [box.checked, box.disabled])).toEqual([
      [true, true],
      [false, true],
    ]);
    expect(page.querySelector("del")?.textContent).toBe("old");
  });

  it("keeps line breaks where GitHub does, and only when asked", () => {
    const steps = "Open it.\nView **a\nfile**.\n\n```\na\nb\n```\n\n| a |\n|---|\n| 1 |";
    expect(html(steps).querySelectorAll("br")).toHaveLength(0);
    const page = render(<Markdown content={steps} lineBreaks />).container;
    expect(page.querySelectorAll("br")).toHaveLength(2);
    expect(page.querySelector("strong br, [data-streamdown=strong] br")).toBeTruthy();
    expect(page.querySelector("pre")?.textContent).toBe("a\nb");
    expect(page.querySelector("td")?.textContent).toBe("1");
  });

  it("draws the HTML people use, inside Markdown", () => {
    const page = html("<details><summary>Logs</summary>\n\n**bold** <kbd>⌘K</kbd>\n\n</details>");
    expect(page.querySelector("details summary")?.textContent).toBe("Logs");
    expect(page.querySelector("details kbd")?.textContent).toBe("⌘K");
  });

  it("colors code, and shows a language nobody knows as it is", () => {
    const page = html("```ts\nconst a = 1;\n```\n\n```nope\nplain\n```\n\nand `inline`");
    expect(page.querySelector(".hljs-keyword")?.textContent).toBe("const");
    expect([...page.querySelectorAll("pre")].map((code) => code.textContent)).toEqual([
      "const a = 1;",
      "plain",
    ]);
    expect(page.querySelector("p code")?.textContent).toBe("inline");
  });

  it("copies code without the clipboard permission a tab never gets", () => {
    const copied = vi.fn();
    document.execCommand = (command: string) => {
      const event = Object.assign(new Event(command, { cancelable: true }), {
        clipboardData: { setData: copied },
      });
      document.dispatchEvent(event);
      return true;
    };
    html("```sh\npnpm i\n```");
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(copied).toHaveBeenCalledExactlyOnceWith("text/plain", "pnpm i");
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });
});

describe("links", () => {
  it("opens https links through the callback, and nothing else", () => {
    const open = vi.fn();
    render(
      <Markdown
        content={
          "[doc](https://a.test/x) [no](javascript:alert(1)) [rel](docs/a.md) http://plain.test " +
          '<a href="https://b.test/y" onclick="steal()">html</a>'
        }
        onOpenLink={open}
      />,
    );
    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://a.test/x",
      "https://b.test/y",
    ]);
    expect(links[1]?.getAttribute("onclick")).toBeNull();
    for (const link of links) expect(fireEvent.click(link)).toBe(false);
    expect(open.mock.calls).toEqual([["https://a.test/x"], ["https://b.test/y"]]);
  });

  it("is text without a way to open it", () => {
    expect(html("[doc](https://a.test/x)").querySelector("a")).toBeNull();
  });
});

describe("images", () => {
  const picture = (n: number): string => `![shot ${n}](https://img.test/${n}.png)`;

  it("reaches no address without a loader", () => {
    const page = html(`${picture(1)} <img src="https://spy.test/p.png" alt="pixel" onerror="x()">`);
    expect(page.querySelector("img")).toBeNull();
    expect(page.textContent).toContain("shot 1");
    expect(page.textContent).toContain("pixel");
  });

  it("shows what the loader brings, from memory", async () => {
    const load = vi.fn(async () => new Blob(["png"], { type: "image/png" }));
    render(
      <Markdown
        content={'<img width="320" alt="screen" src="https://img.test/a.png?x=1&amp;y=2" />'}
        loadImage={load}
      />,
    );
    const image = await screen.findByRole("img", { name: "screen" });
    expect(image.getAttribute("src")).toMatch(/^blob:/);
    expect(image.getAttribute("width")).toBe("320");
    expect(load).toHaveBeenCalledWith("https://img.test/a.png?x=1&y=2");
  });

  it("loads four by itself and the others when asked, without following their link", async () => {
    const load = vi.fn(async () => new Blob(["png"], { type: "image/png" }));
    const open = vi.fn();
    render(
      <Markdown
        content={[1, 2, 3, 4, 1].map(picture).join(" ") + ` [${picture(5)}](https://a.test)`}
        loadImage={load}
        onOpenLink={open}
      />,
    );
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(5));
    expect(load).not.toHaveBeenCalledWith("https://img.test/5.png");
    fireEvent.click(screen.getByRole("button", { name: "Load shot 5" }));
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(6));
    expect(open).not.toHaveBeenCalled();
  });

  it("says why one did not load", async () => {
    const load = (): Promise<Blob> => Promise.reject(new Error("no longer there"));
    render(<Markdown content={picture(1)} loadImage={load} />);
    expect(await screen.findByTitle("no longer there")).toBeTruthy();
  });
});

describe("hostile text", () => {
  it("keeps scripts, frames, styles and handlers out", () => {
    const page = html(
      '<script>x()</script><iframe src="https://a.test"></iframe><style>*{}</style>' +
        '<p style="position:fixed" onmouseover="x()">text</p><form action="https://a.test"><input name="a"></form>',
    );
    expect(page.querySelector("script, iframe, style, form")).toBeNull();
    expect(page.querySelector("[style], [onmouseover]")).toBeNull();
    expect(page.textContent).toContain("text");
  });

  it("shows a text nested too deep as it was written", () => {
    for (const nested of [">".repeat(200), "<div>".repeat(200), "> ".repeat(9_000)]) {
      const page = html(`${nested} hello`);
      expect(page.querySelector("blockquote, div div div div")).toBeNull();
      expect(page.textContent).toBe(`${nested} hello`);
      cleanup();
    }
  });

  it("cuts a long text at a line, and shows the rest when asked", () => {
    const page = html(`${"word ".repeat(10)}\n\n`.repeat(500) + "the end");
    expect(page.textContent).not.toContain("the end");
    fireEvent.click(screen.getByRole("button", { name: "Show the rest of this long text" }));
    expect(page.textContent).toContain("the end");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not hide a very long line behind the short ones above it", () => {
    expect(html(`short\n\n${"word ".repeat(13_000)}`).textContent?.length).toBeGreaterThan(19_000);
  });

  // GitHub accepts a body this long from anyone. In whole, the slowest take
  // several seconds.
  it.each([
    "[](https://a<",
    "[a](https://aaa",
    "[",
    "](",
    "`",
    "**a",
    "~~a",
    "*a ",
    "_a",
    "https://.",
    "a.a_",
    "![a](https://a/b.png)",
    "[^1]",
    "|a|b|\n",
    "<b>",
    "- ",
    "```\n",
  ])(
    "bounds what %j repeated costs",
    (piece) => {
      const head = piece.startsWith("|") ? "|a|b|\n|-|-|\n" : "";
      const content = head + piece.repeat(Math.ceil(65_000 / piece.length));
      html(content);
      // Whole, the same texts take seconds in Chromium; the first part under half of one.
      expect(screen.getByRole("button", { name: /show the rest/i })).toBeTruthy();
    },
    20_000,
  );
});
