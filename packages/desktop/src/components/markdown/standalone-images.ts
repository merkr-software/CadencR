import type { HastNode } from "./shared/prose";

/**
 * How an image stands on the line it was written on: `block` when it has it to
 * itself, `row` when it shares it with other images only. An image among
 * words, in a link or in a table cell has no standing of its own.
 */
export type ImageStanding = "block" | "row";

/** The property left on an `img` for the `img` override to read. */
const STANDING_PROPERTY = "dataImageStanding";

/** An image written as HTML can sit in a `div`, or in no element at all. */
const HOLDS_LINES = new Set(["p", "li", "div"]);
/** What ends a line without a line break: a list item's own blocks. */
const BREAKS_LINE = new Set(["br", "p", "ul", "ol", "pre", "blockquote", "table"]);

/** Marks the images of each source line of `children` that holds nothing else. */
function markLines(children: readonly HastNode[]): void {
  let images: HastNode[] = [];
  let hasWords = false;
  const endLine = (): void => {
    const standing: ImageStanding = images.length > 1 ? "row" : "block";
    if (!hasWords) {
      for (const image of images) {
        image.properties = { ...image.properties, [STANDING_PROPERTY]: standing };
      }
    }
    images = [];
    hasWords = false;
  };
  for (const node of children) {
    if (node.type === "text") {
      const [first, ...rest] = (node.value ?? "").split("\n");
      hasWords ||= first.trim() !== "";
      for (const line of rest) {
        endLine();
        hasWords = line.trim() !== "";
      }
    } else if (node.tagName === "img") images.push(node);
    else if (BREAKS_LINE.has(node.tagName ?? "")) endLine();
    else hasWords = true;
  }
  endLine();
}

function visit(node: HastNode): void {
  if (!node.children) return;
  if (node.type === "root" || HOLDS_LINES.has(node.tagName ?? "")) markLines(node.children);
  node.children.forEach(visit);
}

/**
 * rehype plugin telling the images a message shows from those it sets in a
 * sentence: the first take the room and the actions of a drawn block.
 */
export function markStandaloneImages() {
  return (tree: HastNode): void => visit(tree);
}

export function imageStanding(node: HastNode | undefined): ImageStanding | undefined {
  const standing = node?.properties?.[STANDING_PROPERTY];
  return standing === "block" || standing === "row" ? standing : undefined;
}
