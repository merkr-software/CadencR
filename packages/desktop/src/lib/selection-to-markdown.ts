/**
 * Reconstruct GitHub-flavored markdown from a selected DOM fragment.
 *
 * `Selection.toString()` only yields rendered visible text — list bullets,
 * heading hashes, code fences, link URLs, emphasis markers all vanish.
 * For "Copy" actions we want to preserve those, so we walk the cloned
 * `Range` fragment and re-emit markdown for each tag we recognize.
 *
 * Coverage matches the tag set produced by `<Markdown>` (Streamdown's
 * GFM pipeline): headings, paragraphs, lists and their task boxes, blockquote,
 * code (inline + fenced), links, emphasis, strong, strikethrough, tables,
 * horizontal rule, line break. Anything not recognized falls through to its
 * inner text.
 */

/**
 * On a prompt's reference: its text in the prompt. The element shows a short
 * name, and any part of it copies the whole reference.
 */
export const PROMPT_SOURCE_ATTR = "data-prompt-source";

/** On a code block's card: its language. */
const CODE_BLOCK_ATTR = "data-code-block";
/** On a card that shows a drawing of its code, a diagram: the code itself. */
const DRAWN_CODE_ATTR = "data-drawn-code";
/** The language shown for a block that names none. */
const UNNAMED_LANGUAGE = "text";

const HEADING_TAGS: Readonly<Record<string, string>> = {
  h1: "# ",
  h2: "## ",
  h3: "### ",
  h4: "#### ",
  h5: "##### ",
  h6: "###### ",
};

const INLINE_MARKS: Readonly<Record<string, string | undefined>> = {
  strong: "**",
  b: "**",
  em: "*",
  i: "*",
  del: "~~",
  s: "~~",
  strike: "~~",
};

/**
 * The rendered prompt. Its blocks follow each other as they were typed: an empty
 * element stands for a blank line, and no other blank line is added.
 */
const PROMPT_SELECTOR = ".user-message-markdown";

/** Stands for a newline of a prompt while the others are evened out: STX, which no prompt holds. */
const PROMPT_NEWLINE = "\u0002";

/** Elements that end their own lines. */
const BLOCK_TAGS: ReadonlySet<string> = new Set([
  ...["P", "UL", "OL", "LI", "PRE", "BLOCKQUOTE", "HR"],
  ...["TABLE", "THEAD", "TBODY", "TR"],
  ...["H1", "H2", "H3", "H4", "H5", "H6"],
]);

interface WalkContext {
  /** Stack of ancestor list types (`ul` / `ol`) to determine `<li>` markers. */
  listStack: Array<"ul" | "ol">;
  /** Per-list counters for ordered lists, indexed against `listStack`. */
  orderedCounter: number[];
  /** Directly in a rendered prompt, not in one of its lists or quotes. */
  inPrompt: boolean;
}

export interface SelectionSnapshot {
  ranges: Range[];
  text: string;
}

/**
 * Convert a selection's cloned fragment to markdown source.
 * `range.cloneContents()` produces a `DocumentFragment` already trimmed to
 * the user's selection, including partial elements at the edges — those
 * partial elements still render correctly because the walker is purely
 * structural.
 */
export function fragmentToMarkdown(fragment: DocumentFragment, inPrompt = false): string {
  const ctx: WalkContext = { listStack: [], orderedCounter: [], inPrompt };
  // Word joiners (U+2060) only keep a decoration on its label's line (link
  // marks, project badges): never part of the copied text.
  const markdown = walkChildren(fragment, ctx).replaceAll("\u2060", "");
  // Nested block emitters may leave more than one blank line. A prompt's are its own.
  const evened = inPrompt ? markdown : evenOut(markdown);
  return evened.replaceAll(PROMPT_NEWLINE, "\n").trim();
}

/** At most one blank line in a row. */
function evenOut(markdown: string): string {
  return markdown.replace(/\n{3,}/g, "\n\n");
}

/** Snapshot a live selection before a context menu can collapse it. */
export function captureSelectionSnapshot(selection: Selection): SelectionSnapshot {
  const ranges: Range[] = [];
  for (let index = 0; index < selection.rangeCount; index++) {
    ranges.push(selection.getRangeAt(index).cloneRange());
  }
  return { ranges, text: selection.toString() };
}

/** Rebuild Markdown lazily from a previously captured selection. */
export function selectionSnapshotToMarkdown(selection: SelectionSnapshot): string {
  let markdown = "";
  for (const range of selection.ranges) markdown += rangeToMarkdown(range);
  return markdown || selection.text;
}

function closestElement(node: Node, selector: string): Element | null {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest(selector) ?? null;
}

/** The prompt's reference `node` is in, if any. */
export function promptReferenceAround(node: Node): Element | null {
  return closestElement(node, `[${PROMPT_SOURCE_ATTR}]`);
}

/** Whether the selected blocks are the prompt's own, not those of a list or quote in it. */
function isInPrompt(range: Range): boolean {
  const container = closestElement(
    range.commonAncestorContainer,
    `ul, ol, blockquote, ${PROMPT_SELECTOR}`,
  );
  return container?.matches(PROMPT_SELECTOR) ?? false;
}

function rangeToMarkdown(range: Range): string {
  // Inside one reference, the cloned fragment would be a bare piece of its name.
  const source = promptReferenceAround(range.commonAncestorContainer)?.getAttribute(
    PROMPT_SOURCE_ATTR,
  );
  return source ?? fragmentToMarkdown(range.cloneContents(), isInPrompt(range));
}

function holdsPromptReference(range: Range): boolean {
  return (
    promptReferenceAround(range.commonAncestorContainer) !== null ||
    range.cloneContents().querySelector(`[${PROMPT_SOURCE_ATTR}]`) !== null
  );
}

/** The selected HTML for a rich target, each reference as the prompt holds it. */
function selectionToHtml(ranges: readonly Range[]): string {
  const container = document.createElement("div");
  for (const range of ranges) container.append(range.cloneContents());
  for (const reference of container.querySelectorAll(`[${PROMPT_SOURCE_ATTR}]`)) {
    const source = reference.getAttribute(PROMPT_SOURCE_ATTR) ?? "";
    reference.replaceWith(reference.textContent === "" ? "" : source);
  }
  return container.innerHTML;
}

/**
 * `copy` handler: the browser would copy the short names it shows. Only a
 * selection that holds a prompt's reference is rewritten; any other, and text
 * fields, keep the native copy.
 */
export function copyPromptReferences(event: ClipboardEvent): void {
  const selection = window.getSelection();
  if (event.defaultPrevented || !event.clipboardData || !selection || selection.isCollapsed) return;
  const snapshot = captureSelectionSnapshot(selection);
  if (!snapshot.ranges.some(holdsPromptReference)) return;
  event.preventDefault();
  event.clipboardData.setData("text/plain", selectionSnapshotToMarkdown(snapshot));
  event.clipboardData.setData("text/html", selectionToHtml(snapshot.ranges));
}

/** Walk every child node of `parent`, concatenating their markdown output. */
function walkChildren(parent: ParentNode, ctx: WalkContext): string {
  let out = "";
  for (let n = parent.firstChild; n !== null; n = n.nextSibling) out += walk(n, ctx);
  return out;
}

function walk(node: Node, ctx: WalkContext): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = withoutBlockGap(node);
    // Markdown renders a line break as `<br>` and a newline: one break, not two.
    return isLineBreak(node.previousSibling) ? text.replace(/^\n/, "") : text;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  return renderElement(tag, el, ctx);
}

function isLineBreak(node: Node | null): boolean {
  return node instanceof Element && node.tagName === "BR";
}

/** A text node without the newline the renderer writes around a block, which ends its own line. */
function withoutBlockGap(node: Node): string {
  let text = node.textContent ?? "";
  if (isBlock(node.previousSibling)) text = text.replace(/^\s*\n/, "");
  if (isBlock(node.nextSibling) && !isPlainDiv(node.previousSibling)) {
    text = text.replace(/\n\s*$/, "");
  }
  return text;
}

function isBlock(node: Node | null): boolean {
  if (!(node instanceof Element)) return false;
  return node.tagName === "DIV" ? !isPlainDiv(node) : BLOCK_TAGS.has(node.tagName);
}

/** A `div` from an agent's own HTML. It ends no line: the newline beside it is all that does. */
function isPlainDiv(node: Node | null): boolean {
  return (
    node instanceof Element &&
    node.tagName === "DIV" &&
    !isBlankLine(node) &&
    !node.hasAttribute(CODE_BLOCK_ATTR) &&
    node.querySelector(":scope > table") === null
  );
}

/** Only a prompt holds one: an empty `div` draws nothing elsewhere. */
function isBlankLine(el: Element): boolean {
  return el.tagName === "DIV" && el.firstChild === null;
}

/** After a block: its line's end, and the blank line the prompt would show itself. */
function blockEnd(ctx: WalkContext): string {
  return ctx.inPrompt ? "\n" : "\n\n";
}

/** A block whose children keep the usual spacing, in a prompt too. */
function walkNested(el: Element, ctx: WalkContext): string {
  const inner = walkChildren(el, { ...ctx, inPrompt: false });
  return ctx.inPrompt ? evenOut(inner) : inner;
}

function renderElement(tag: string, el: Element, ctx: WalkContext): string {
  const promptSource = el.getAttribute(PROMPT_SOURCE_ATTR);
  // Empty when the selection only touches the reference's edge.
  if (promptSource !== null) return el.textContent === "" ? "" : promptSource;
  // Inline formatting first: it can appear nested inside everything.
  // Streamdown draws strong text as a span.
  const isStrongSpan = el.getAttribute("data-streamdown") === "strong";
  const mark = isStrongSpan ? "**" : INLINE_MARKS[tag];
  if (mark) return `${mark}${walkChildren(el, ctx)}${mark}`;
  if (tag === "input") return renderTaskBox(el);
  if (tag === "a") return renderLink(el, ctx);
  if (tag === "code") return renderCode(el, ctx);
  if (tag === "br") return "\n";
  return renderBlock(tag, el, ctx);
}

/** A block-level element; any other passes its children through. */
function renderBlock(tag: string, el: Element, ctx: WalkContext): string {
  if (tag === "pre") return renderFence(el.textContent ?? "", "", ctx);
  if (el.hasAttribute(CODE_BLOCK_ATTR)) return renderCodeBlock(el, ctx);
  if (tag in HEADING_TAGS) return `${HEADING_TAGS[tag]}${walkChildren(el, ctx)}${blockEnd(ctx)}`;
  if (tag === "p") return `${walkChildren(el, ctx)}${blockEnd(ctx)}`;
  if (tag === "blockquote") return renderBlockquote(el, ctx);
  if (tag === "hr") return ctx.inPrompt ? "---\n" : "\n---\n\n";
  if (tag === "ul" || tag === "ol") return renderList(tag, el, ctx);
  if (tag === "li") return renderListItem(el, ctx);
  if (tag === "table") return `${walkChildren(el, ctx)}${ctx.inPrompt ? "" : "\n"}`;
  if (tag === "thead") return `${walkChildren(el, ctx)}${headerRule(el)}\n`;
  if (tag === "tr") return `${renderRow(el, ctx)}\n`;
  if (el.matches(PROMPT_SELECTOR)) return renderPrompt(el, ctx);
  return ctx.inPrompt && isBlankLine(el) ? "\n" : walkChildren(el, ctx);
}

function renderPrompt(el: Element, ctx: WalkContext): string {
  const prompt = walkChildren(el, { ...ctx, inPrompt: true });
  return `${prompt.trimEnd().replaceAll("\n", PROMPT_NEWLINE)}\n\n`;
}

function renderLink(el: Element, ctx: WalkContext): string {
  const href = el.getAttribute("href") ?? "";
  const text = walkChildren(el, ctx);
  if (!href) return text;
  return `[${text}](${href})`;
}

/** A task's box. Any other input is a control, not text. */
function renderTaskBox(el: Element): string {
  if (!(el instanceof HTMLInputElement) || el.type !== "checkbox") return "";
  return el.checked ? "[x]" : "[ ]";
}

/** Inline `<code>`; fenced code blocks are handled by `renderFence`. */
function renderCode(el: Element, ctx: WalkContext): string {
  if (el.parentElement?.tagName.toLowerCase() === "pre") {
    return walkChildren(el, ctx);
  }
  return `\`${walkChildren(el, ctx)}\``;
}

/** A code block's card: its header (language, buttons) is not part of the code. */
function renderCodeBlock(el: Element, ctx: WalkContext): string {
  const language = el.getAttribute(CODE_BLOCK_ATTR) ?? "";
  const drawn = el.getAttribute(DRAWN_CODE_ATTR);
  // The header alone is not the drawing.
  if (drawn !== null) return el.children.length > 1 ? renderFence(drawn, language, ctx) : "";
  // A highlighter that is still loading says so beside its `<code>`.
  const pre = el.querySelector("pre code") ?? el.querySelector("pre");
  // A very long block only holds the lines on screen.
  const lines = pre ? [pre] : Array.from(el.querySelectorAll("[data-large-code-line]"));
  // Empty when the selection ends in the header.
  if (lines.length === 0) return "";
  return renderFence(
    // Highlighted spans collapse back to their source. A large block's empty line
    // holds a no-break space, to keep its height.
    lines.map((line) => (line.textContent ?? "").replace(/^\u00a0$/, "")).join("\n"),
    language === UNNAMED_LANGUAGE ? "" : language,
    ctx,
  );
}

function renderFence(text: string, language: string, ctx: WalkContext): string {
  const code = text.replace(/\n+$/, "");
  const fenced = `\`\`\`${language}\n${code}\n\`\`\`${blockEnd(ctx)}`;
  return ctx.inPrompt ? fenced : `\n${fenced}`;
}

function renderBlockquote(el: Element, ctx: WalkContext): string {
  const inner = walkNested(el, ctx).replace(/\n+$/, "");
  const quoted = inner
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${quoted}${blockEnd(ctx)}`;
}

function renderList(tag: "ul" | "ol", el: Element, ctx: WalkContext): string {
  ctx.listStack.push(tag);
  ctx.orderedCounter.push(Number(el.getAttribute("start") ?? 1) - 1);
  const inner = walkNested(el, ctx);
  ctx.listStack.pop();
  ctx.orderedCounter.pop();
  // Nested lists need a leading newline so they don't run on with the
  // parent `<li>`'s text; top-level lists get a trailing blank line so
  // following blocks are visually separated.
  const isNested = ctx.listStack.length > 0;
  const prefix = isNested ? "\n" : "";
  // The blank line after a loose list is the prompt's own to show.
  if (ctx.inPrompt) return `${prefix}${inner.trimEnd()}\n`;
  return `${prefix}${inner}${isNested ? "" : "\n"}`;
}

function renderListItem(el: Element, ctx: WalkContext): string {
  const depth = Math.max(0, ctx.listStack.length - 1);
  const indent = "  ".repeat(depth);
  const listType = ctx.listStack[ctx.listStack.length - 1] ?? "ul";
  let marker: string;
  if (listType === "ol") {
    const idx = ctx.orderedCounter.length - 1;
    ctx.orderedCounter[idx] = (ctx.orderedCounter[idx] ?? 0) + 1;
    marker = `${ctx.orderedCounter[idx]}. `;
  } else {
    marker = "- ";
  }
  // Children render with the current list context, so any nested list emits
  // its own depth-aware indent — we don't re-indent here.
  const inner = walkChildren(el, ctx).replace(/\n+$/, "");
  const isLoose = Array.from(el.children).some((child) => child.tagName === "P");
  return `${indent}${marker}${inner}\n${isLoose ? "\n" : ""}`;
}

function renderRow(el: Element, ctx: WalkContext): string {
  const cells = Array.from(el.children, (cell) => asTableCell(walkChildren(cell, ctx)));
  return `| ${cells.join(" | ")} |`;
}

function headerRule(head: Element): string {
  const cells = Array.from(head.querySelector("tr")?.children ?? [], () => "---");
  return `| ${cells.join(" | ")} |`;
}

/**
 * A cell's Markdown on one line: a line break (a `<br>`, a newline) is written
 * `<br>`, the only break a GFM table cell can hold, and a pipe is escaped so it
 * does not end the cell.
 */
export function asTableCell(markdown: string): string {
  return markdown
    .trim()
    .replace(/[^\S\n]*\n[^\S\n]*/g, "<br>")
    .replaceAll("|", "\\|");
}
