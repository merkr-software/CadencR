// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  captureSelectionSnapshot,
  fragmentToMarkdown,
  selectionSnapshotToMarkdown,
} from "./selection-to-markdown";

/** Build a `DocumentFragment` from an HTML string (mirrors `range.cloneContents`). */
function fragment(html: string): DocumentFragment {
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  return tpl.content;
}

describe("fragmentToMarkdown", () => {
  it("re-emits unordered list bullets", () => {
    expect(fragmentToMarkdown(fragment("<ul><li>one</li><li>two</li></ul>"))).toBe("- one\n- two");
  });

  it("re-emits ordered list numbering", () => {
    expect(fragmentToMarkdown(fragment("<ol><li>a</li><li>b</li></ol>"))).toBe("1. a\n2. b");
  });

  it("keeps the tight or loose spacing of a rendered list", () => {
    expect(
      fragmentToMarkdown(fragment("<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n<p>end</p>")),
    ).toBe("- one\n- two\n\nend");
    expect(
      fragmentToMarkdown(fragment("<ul>\n<li>\n<p>one</p>\n</li>\n<li>\n<p>two</p>\n</li>\n</ul>")),
    ).toBe("- one\n\n- two");
    expect(
      fragmentToMarkdown(fragment("<ul>\n<li>parent\n<ul>\n<li>child</li>\n</ul>\n</li>\n</ul>")),
    ).toBe("- parent\n  - child");
  });

  it("keeps a line break between two inline elements of an item", () => {
    expect(fragmentToMarkdown(fragment("<ul><li><b>a</b>\n<b>b</b></li></ul>"))).toBe(
      "- **a**\n**b**",
    );
  });

  it("numbers an ordered list from its first number", () => {
    expect(fragmentToMarkdown(fragment('<ol start="3"><li>c</li><li>d</li></ol>'))).toBe(
      "3. c\n4. d",
    );
  });

  it("indents nested lists", () => {
    const html = "<ul><li>parent<ul><li>child</li></ul></li></ul>";
    expect(fragmentToMarkdown(fragment(html))).toBe("- parent\n  - child");
  });

  it("re-emits headings with the right number of hashes", () => {
    expect(fragmentToMarkdown(fragment("<h1>Title</h1><h3>Sub</h3>"))).toBe("# Title\n\n### Sub");
  });

  it("preserves bold, italic, and strikethrough", () => {
    const html = "<p><strong>bold</strong> and <em>italic</em> and <del>gone</del></p>";
    expect(fragmentToMarkdown(fragment(html))).toBe("**bold** and *italic* and ~~gone~~");
  });

  it("re-emits inline code with backticks", () => {
    expect(fragmentToMarkdown(fragment("<p>see <code>foo()</code> here</p>"))).toBe(
      "see `foo()` here",
    );
  });

  it("re-emits fenced code blocks", () => {
    expect(fragmentToMarkdown(fragment("<pre><code>const x = 1;\n</code></pre>"))).toBe(
      "```\nconst x = 1;\n```",
    );
  });

  it("leaves the header of a code block out, its language kept", () => {
    const card = (language: string, body: string) =>
      `<div data-code-block="${language}"><div><span>${language}</span><button>Copy</button></div>${body}</div>`;
    expect(
      fragmentToMarkdown(fragment(`<p>a</p>\n${card("ts", "<pre><code>b;\n</code></pre>")}`)),
    ).toBe("a\n\n```ts\nb;\n```");
    expect(fragmentToMarkdown(fragment(card("text", "<pre>b</pre>")))).toBe("```\nb\n```");
    const lines = "<div data-large-code-line>b</div><div data-large-code-line>c</div>";
    expect(fragmentToMarkdown(fragment(card("ts", `<p>Large</p>${lines}`)))).toBe(
      "```ts\nb\nc\n```",
    );
    expect(fragmentToMarkdown(fragment(card("ts", "")))).toBe("");
    const spaced = "<div data-large-code-line>b</div><div data-large-code-line>\u00a0</div>";
    expect(
      fragmentToMarkdown(fragment(card("ts", `${spaced}<div data-large-code-line>c</div>`))),
    ).toBe("```ts\nb\n\nc\n```");
  });

  it("takes a diagram's code from its card", () => {
    const card = (body: string) =>
      `<div data-code-block="mermaid" data-drawn-code="graph TD;\nA--&gt;B"><div>mermaid</div>${body}</div>`;
    expect(
      fragmentToMarkdown(fragment(`<p>see</p>${card("<div><svg><text>A</text></svg></div>")}`)),
    ).toBe("see\n\n```mermaid\ngraph TD;\nA-->B\n```");
    // The selection ends in its header.
    expect(fragmentToMarkdown(fragment(`<p>see</p>${card("")}`))).toBe("see");
  });

  it("keeps the lines of plain divs apart", () => {
    expect(fragmentToMarkdown(fragment("<div>one</div>\n<div>two</div>\n<p>end</p>"))).toBe(
      "one\ntwo\nend",
    );
  });

  it("re-emits task boxes, and no other control", () => {
    const html =
      '<ul><li><input type="checkbox" checked> a</li><li><input type="checkbox"> b</li></ul><input value="x">';
    expect(fragmentToMarkdown(fragment(html))).toBe("- [x] a\n- [ ] b");
  });

  it("re-emits a table with the rule under its header", () => {
    const html =
      "<table>\n<thead>\n<tr><th>a</th><th>b</th></tr>\n</thead>\n<tbody>\n<tr><td>1|2</td><td>x<br>y</td></tr>\n</tbody>\n</table>";
    expect(fragmentToMarkdown(fragment(html))).toBe("| a | b |\n| --- | --- |\n| 1\\|2 | x<br>y |");
  });

  it("re-emits links with their href", () => {
    expect(fragmentToMarkdown(fragment('<p>see <a href="https://x.com">site</a></p>'))).toBe(
      "see [site](https://x.com)",
    );
  });

  it("re-emits blockquotes", () => {
    expect(fragmentToMarkdown(fragment("<blockquote><p>hello</p></blockquote>"))).toBe("> hello");
  });

  it("re-emits horizontal rules", () => {
    expect(fragmentToMarkdown(fragment("<p>a</p><hr><p>b</p>"))).toBe("a\n\n---\n\nb");
  });

  it("keeps one line break per rendered break, and bold text drawn as a span", () => {
    const html = '<p>a<br>\nb <span data-streamdown="strong">c</span></p>';
    expect(fragmentToMarkdown(fragment(html))).toBe("a\nb **c**");
  });

  it("re-emits a prompt's reference from its source, whatever name it shows", () => {
    const token = '<a href="#" data-prompt-source="@src/a.ts"><span role="img">a.ts</span></a>';
    expect(fragmentToMarkdown(fragment(`<p>see ${token} now</p>`))).toBe("see @src/a.ts now");
  });

  it("falls back to plain text for unknown tags", () => {
    expect(fragmentToMarkdown(fragment("<span>plain</span>"))).toBe("plain");
  });

  it("preserves bullets even when the selection clones a partial <ul>", () => {
    // Selecting from inside the first <li> through inside the second <li>
    // produces a fragment without the enclosing <ul>; the walker should
    // still mark each <li> with `- `.
    expect(fragmentToMarkdown(fragment("<li>one</li><li>two</li>"))).toBe("- one\n- two");
  });
});

describe("selection snapshots", () => {
  it("preserves ranges and derives Markdown after the live selection is cleared", () => {
    const heading = document.createElement("h2");
    heading.textContent = "Deferred heading";
    document.body.append(heading);
    const range = document.createRange();
    range.selectNode(heading);
    const selection = window.getSelection();
    selection?.addRange(range);

    const snapshot = captureSelectionSnapshot(selection!);
    selection?.removeAllRanges();

    expect(selectionSnapshotToMarkdown(snapshot)).toBe("## Deferred heading");
    heading.remove();
  });
});
