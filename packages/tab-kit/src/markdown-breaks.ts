interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
}

/** A remark plugin: a line that ends in the source ends on screen too. */
export function keepLineBreaks() {
  return (tree: MarkdownNode): void => {
    const waiting = [tree];
    for (let node = waiting.pop(); node; node = waiting.pop()) {
      if (!node.children) continue;
      node.children = node.children.flatMap(brokenLines);
      waiting.push(...node.children);
    }
  };
}

function brokenLines(node: MarkdownNode): MarkdownNode[] {
  if (node.type !== "text" || !node.value?.includes("\n")) return [node];
  return node.value
    .split("\n")
    .flatMap((line, index) => [
      ...(index > 0 ? [{ type: "break" }] : []),
      ...(line ? [{ type: "text", value: line }] : []),
    ]);
}
