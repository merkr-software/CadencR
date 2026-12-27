import { TextNode, type EditorConfig, type LexicalNode, type SerializedTextNode } from "lexical";
import type { PromptSpanStyle } from "../prompt-syntax";

const NOT_PROSE: ReadonlySet<PromptSpanStyle> = new Set(["code", "mark", "url", "lang"]);

function dressSpan(element: HTMLElement, styles: readonly PromptSpanStyle[]): void {
  element.className = styles.map((style) => `md-${style}`).join(" ");
  if (styles.some((style) => NOT_PROSE.has(style))) element.spellcheck = false;
  else element.removeAttribute("spellcheck");
}

export function sameStyles(a: readonly PromptSpanStyle[], b: readonly PromptSpanStyle[]): boolean {
  return a.length === b.length && a.every((style, index) => style === b[index]);
}

/** A run of the draft drawn as markdown. Its text is the source, marks included. */
export class MarkdownTextNode extends TextNode {
  __styles: readonly PromptSpanStyle[] = [];

  static getType(): string {
    return "prompt-markdown";
  }

  static clone(node: MarkdownTextNode): MarkdownTextNode {
    return new MarkdownTextNode(node.__text, node.__key);
  }

  static importJSON(serialized: SerializedTextNode): MarkdownTextNode {
    return new MarkdownTextNode().updateFromJSON(serialized);
  }

  afterCloneFrom(previous: this): void {
    super.afterCloneFrom(previous);
    this.__styles = previous.__styles;
  }

  getStyles(): readonly PromptSpanStyle[] {
    return this.getLatest().__styles;
  }

  createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    dressSpan(element, this.__styles);
    return element;
  }

  updateDOM(previous: this, element: HTMLElement, config: EditorConfig): boolean {
    const isReplaced = super.updateDOM(previous, element, config);
    if (!sameStyles(previous.__styles, this.__styles)) dressSpan(element, this.__styles);
    return isReplaced;
  }
}

export function $createMarkdownTextNode(
  text: string,
  styles: readonly PromptSpanStyle[],
): MarkdownTextNode {
  const node = new MarkdownTextNode(text);
  node.__styles = styles;
  return node;
}

export function $isMarkdownTextNode(
  node: LexicalNode | null | undefined,
): node is MarkdownTextNode {
  return node instanceof MarkdownTextNode;
}
