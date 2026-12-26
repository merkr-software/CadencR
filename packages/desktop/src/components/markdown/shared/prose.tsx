import type { ReactElement, ReactNode } from "react";
import { ArrowUpRightIcon } from "lucide-react";
import type { Components } from "streamdown";

/** The slice of a hast tree the markdown overrides touch. */
export interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

export function extractText(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(extractText).join("");
  if (children && typeof children === "object" && "props" in children) {
    const element = children as ReactElement<{ children?: ReactNode }>;
    return extractText(element.props.children);
  }
  return "";
}

/**
 * Whether a link's label is images and nothing else: a badge. An icon beside
 * words (`<img> Open in X`) is still a text link and keeps its external mark.
 */
export function isImageOnlyLabel(node: HastNode | undefined): boolean {
  const content = (node?.children ?? []).filter(
    (child) => child.type !== "text" || child.value?.trim(),
  );
  return (
    content.length > 0 &&
    content.every(
      (child) =>
        child.type === "element" && (child.tagName === "img" || child.tagName === "picture"),
    )
  );
}

/** The language a `code` element's fence names, and whether it is a block at all. */
export function fenceOf(
  className: string | undefined,
  node: { position?: { start: { line: number }; end: { line: number } } } | undefined,
): { language: string } | null {
  const language = /language-([\w-]+)/.exec(className ?? "")?.[1];
  const isBlock = node?.position && node.position.start.line !== node.position.end.line;
  return language || isBlock ? { language: language ?? "text" } : null;
}

/**
 * Marks a link that leaves the app. The word joiner forbids a line break before
 * the icon (an SVG is an atomic inline, so the browser would otherwise wrap it
 * alone onto the next line).
 */
export function ExternalLinkMark(): ReactElement {
  return (
    <span aria-hidden className="select-none">
      {"\u2060"}
      <ArrowUpRightIcon className="ml-px inline size-[0.85em] align-[-0.05em] opacity-70" />
    </span>
  );
}

/** A table that scrolls sideways in its own box. */
export function ScrollingTable({ children }: { children?: ReactNode }): ReactElement {
  return (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse text-xs">{children}</table>
    </div>
  );
}

/** The elements that need nothing but their look. */
export const PROSE_COMPONENTS = {
  h1: ({ children }) => (
    <h1 className="text-2xl font-bold mt-5 mb-2 text-[var(--acc-purple)]">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-xl font-bold mt-4 mb-2 text-[var(--acc-cyan)]">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-lg font-semibold mt-3 mb-1.5 text-[var(--acc-green)]">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-base font-semibold mt-2 mb-1 text-[var(--acc-orange)]">{children}</h4>
  ),
  h5: ({ children }) => (
    <h5 className="text-sm font-semibold mt-2 mb-1 text-[var(--acc-pink)]">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="text-xs font-semibold mt-1 mb-0.5 text-[var(--acc-yellow)]">{children}</h6>
  ),
  pre: ({ children }) => <>{children}</>,
  // A `<source srcset>` would make the browser load its remote URL and skip
  // the `<img>`, which the CSP blocks and a proxy may serve instead. Unwrap
  // `<picture>` so only the `img` override loads.
  picture: ({ children }) => <>{children}</>,
  source: () => null,
  // Streamdown sets `text-sm` on these, undoing preflight's smaller size.
  sub: ({ children }) => <sub className="text-[0.8em]">{children}</sub>,
  sup: ({ children }) => <sup className="text-[0.8em]">{children}</sup>,
  th: ({ children }) => (
    <th className="border border-border bg-muted px-2 py-1 text-left font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="border border-border px-2 py-1">{children}</td>,
  blockquote: ({ children }) => (
    <blockquote className="my-1 border-l-2 border-[var(--acc-comment)] pl-3 text-[var(--acc-comment)] italic">
      {children}
    </blockquote>
  ),
  ul: ({ children }) => <ul className="my-1 ps-[2em] list-disc space-y-0.5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="my-1 ps-[2em] list-decimal space-y-0.5">
      {children}
    </ol>
  ),
  hr: () => <hr className="my-3 border-border" />,
  p: ({ children }) => <p className="my-1">{children}</p>,
} satisfies Components;
