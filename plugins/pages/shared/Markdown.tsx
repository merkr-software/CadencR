import { Fragment, memo, type ReactElement, type ReactNode } from "react";

type Block =
  | { kind: "heading" | "paragraph" | "quote"; text: string }
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] };

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const ITEM = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/;

/** Enough of Markdown to read a ticket. Anything else stays as its text. */
export function parseBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.split(/\r\n?|[\n\u2028\u2029]/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const last = blocks.at(-1);
    const fence = FENCE.exec(line)?.[1];
    if (fence) {
      const code: string[] = [];
      while (++index < lines.length && !lines[index]?.trimStart().startsWith(fence))
        code.push(lines[index] ?? "");
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      blocks.push({ kind: "paragraph", text: "" });
      continue;
    }
    const heading = HEADING.exec(line);
    const item = ITEM.exec(line);
    const quote = QUOTE.exec(line);
    if (heading) blocks.push({ kind: "heading", text: heading[1] ?? "" });
    else if (item) {
      const ordered = item[1] !== undefined;
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[2] ?? "");
      else blocks.push({ kind: "list", ordered, items: [item[2] ?? ""] });
    } else if (quote) {
      if (last?.kind === "quote") last.text += `\n${quote[1] ?? ""}`;
      else blocks.push({ kind: "quote", text: quote[1] ?? "" });
    } else if (last?.kind === "paragraph" && last.text) last.text += `\n${line}`;
    else blocks.push({ kind: "paragraph", text: line });
  }
  return blocks.filter((block) => block.kind !== "paragraph" || block.text);
}

/**
 * Every repetition that can start over at each character is bounded: a ticket is
 * written by anyone, and an unbounded one lets a crafted text hang the page.
 */
const INLINE =
  /(`{1,8})([^`]+?)\1|\*\*([^*]+?)\*\*|(?<![\p{L}\p{N}*_])([*_])([^\s*_](?:[^*_\n]*[^\s*_])?)\4(?![\p{L}\p{N}*_])|!?\[([^[\]]{0,500})\]\((https?:\/\/[^\s)]{1,2000})(?:\s[^)\n]{0,200})?\)|(https?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"*_])/gu;

type OpenLink = (url: string) => void;

function inline(text: string, open: OpenLink): ReactNode[] {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > from) parts.push(text.slice(from, match.index));
    from = match.index + match[0].length;
    const [whole, , code, bold, , emphasis, label, target, bare] = match;
    if (code !== undefined)
      parts.push(
        <code key={match.index} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.92em]">
          {code}
        </code>,
      );
    else if (bold !== undefined) parts.push(<strong key={match.index}>{bold}</strong>);
    else if (emphasis !== undefined) parts.push(<em key={match.index}>{emphasis}</em>);
    else {
      const url = target ?? bare ?? "";
      parts.push(
        <ExternalLink key={match.index} url={url} open={open}>
          {label || (whole.startsWith("!") ? "Image" : url)}
        </ExternalLink>,
      );
    }
  }
  parts.push(text.slice(from));
  return parts;
}

/** Cadencr opens `https:` links only, once the user confirmed. */
function ExternalLink({
  url,
  open,
  children,
}: {
  url: string;
  open: OpenLink;
  children: ReactNode;
}): ReactElement {
  if (!url.startsWith("https://")) return <>{children}</>;
  return (
    <button
      type="button"
      title={url}
      onClick={() => open(url)}
      className="cursor-pointer rounded-sm break-all text-primary underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/60"
    >
      {children}
    </button>
  );
}

/** Ticket text as React elements: no HTML of it ever reaches the page. */
export const Markdown = memo(function Markdown({
  source,
  open,
}: {
  source: string;
  open: OpenLink;
}): ReactElement {
  return (
    <div className="flex flex-col gap-3 text-[13px] leading-relaxed [overflow-wrap:anywhere]">
      {parseBlocks(source).map((block, index) => (
        <Fragment key={index}>{renderBlock(block, open)}</Fragment>
      ))}
    </div>
  );
});

function renderBlock(block: Block, open: OpenLink): ReactElement {
  switch (block.kind) {
    case "heading":
      return <h3 className="pt-1 text-[13px] font-semibold">{inline(block.text, open)}</h3>;
    case "code":
      return (
        <pre className="overflow-x-auto rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-normal [overflow-wrap:normal]">
          {block.text}
        </pre>
      );
    case "quote":
      return (
        <blockquote className="border-l-2 border-border pl-3 whitespace-pre-wrap text-muted-foreground">
          {inline(block.text, open)}
        </blockquote>
      );
    case "list": {
      const items = block.items.map((item, index) => <li key={index}>{inline(item, open)}</li>);
      return block.ordered ? (
        <ol className="list-decimal space-y-1 pl-5">{items}</ol>
      ) : (
        <ul className="list-disc space-y-1 pl-5">{items}</ul>
      );
    }
    case "paragraph":
      return <p className="whitespace-pre-wrap">{inline(block.text, open)}</p>;
  }
}
