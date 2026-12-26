import type { HastNode } from "@/components/markdown/shared/prose";

/** Deeper than anyone writes, and far from what exhausts a browser's layout. */
const MAX_DEPTH = 100;

/** A rehype plugin refusing a tree nested past `MAX_DEPTH`; it never recurses itself. */
export function shallowEnough() {
  return (tree: HastNode): void => {
    let level: HastNode[] = [tree];
    for (let depth = 0; level.length > 0; depth += 1) {
      if (depth > MAX_DEPTH) throw new Error("This Markdown is nested too deep");
      level = level.flatMap((node) => node.children ?? []);
    }
  };
}
