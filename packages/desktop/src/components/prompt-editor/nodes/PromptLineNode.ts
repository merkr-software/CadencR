import {
  ParagraphNode,
  type EditorConfig,
  type LexicalNode,
  type SerializedParagraphNode,
} from "lexical";
import type { PromptLine } from "../prompt-syntax";

/** What formatting adds to a line. Derived from the text, so never exported. */
export interface PromptLineFormat {
  line: PromptLine;
  /** Width in `em` of the marker that wrapped lines align after, or 0. */
  hang: number;
}

export const PLAIN_LINE: PromptLineFormat = {
  line: { kind: "text", prefixLength: 0, fence: null },
  hang: 0,
};

function dressLine(element: HTMLElement, { line, hang }: PromptLineFormat): void {
  if (line.kind === "text") delete element.dataset.line;
  else element.dataset.line = line.kind;
  if (hang === 0) element.style.removeProperty("--prompt-line-hang");
  else element.style.setProperty("--prompt-line-hang", `${hang}em`);
  if (line.kind.startsWith("fence")) element.spellcheck = false;
  else element.removeAttribute("spellcheck");
}

/** One line of the draft: one paragraph, so a line can own its block style. */
export class PromptLineNode extends ParagraphNode {
  __lineFormat: PromptLineFormat = PLAIN_LINE;
  /** The list marker the line break wrote here, until it was typed again. */
  __writtenMarker: string | null = null;

  static getType(): string {
    return "prompt-line";
  }

  static clone(node: PromptLineNode): PromptLineNode {
    return new PromptLineNode(node.__key);
  }

  static importJSON(serialized: SerializedParagraphNode): PromptLineNode {
    return new PromptLineNode().updateFromJSON(serialized);
  }

  afterCloneFrom(previous: this): void {
    super.afterCloneFrom(previous);
    this.__lineFormat = previous.__lineFormat;
    this.__writtenMarker = previous.__writtenMarker;
  }

  getLineFormat(): PromptLineFormat {
    return this.getLatest().__lineFormat;
  }

  setLineFormat(format: PromptLineFormat): void {
    this.getWritable().__lineFormat = format;
  }

  getWrittenMarker(): string | null {
    return this.getLatest().__writtenMarker;
  }

  setWrittenMarker(marker: string | null): void {
    this.getWritable().__writtenMarker = marker;
  }

  createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    dressLine(element, this.__lineFormat);
    return element;
  }

  updateDOM(previous: this, element: HTMLElement, config: EditorConfig): boolean {
    if (previous.__lineFormat !== this.__lineFormat) dressLine(element, this.__lineFormat);
    return super.updateDOM(previous, element, config);
  }
}

export function $isPromptLineNode(node: LexicalNode | null | undefined): node is PromptLineNode {
  return node instanceof PromptLineNode;
}

/** For `LexicalComposer`: every paragraph Lexical makes is a prompt line. */
export const PROMPT_LINE_REPLACEMENT = {
  replace: ParagraphNode,
  with: () => new PromptLineNode(),
  withKlass: PromptLineNode,
};
