import {
  ElementTypes,
  NodeTypes,
  parse,
  type ElementNode,
  type TemplateChildNode,
} from "@vue/compiler-dom";

import type { VueComponentUse, VueNode } from "./probe-schema";
import {
  camel,
  fitsContent,
  fitsProps,
  fitsStatic,
  hasDirective,
  isDynamic,
  isElement,
} from "./vue-tag";

/** One tag of a template, with what surrounds it. */
interface TemplateTag {
  node: ElementNode;
  /** The nearest plain element around it. */
  parent: TemplateTag | null;
  /** Nothing but `<template>` between `parent` (or the root) and it. */
  direct: boolean;
  /** The nearest component whose slot it is in. */
  within: TemplateTag | null;
}

/** What Vue renders at one place among a parent's children. */
interface Slot {
  /** An element, a component, text…, as the probe names them; `null` when it varies. */
  kind: string | null;
  tags: ElementNode[];
}

/** 0-based. */
export interface TemplatePosition {
  line: number;
  column: number;
  /** How many lines the opening tag is written on. */
  lines: number;
}

const pascal = (name: string): string => camel(name).replace(/^\w/, (c) => c.toUpperCase());

/** A `.vue` file's template. It is only read: nothing in it is run. */
export class VueTemplate {
  private readonly tags: TemplateTag[] = [];
  private readonly roots: TemplateChildNode[] = [];
  private readonly slots = new Map<TemplateChildNode[], Slot[] | null>();

  constructor(source: string) {
    const file = parse(source, { parseMode: "sfc", comments: true, onError: () => undefined });
    const template = file.children.find((node) => isElement(node) && node.tag === "template");
    if (!template || !isElement(template)) return;
    this.roots = template.children;
    this.collect(template.children, { parent: null, direct: true, within: null });
  }

  /** Where the element described by `node` is written; `null` when several tags fit. */
  findElement(node: VueNode): TemplatePosition | null {
    return this.only((tag) => this.fitsElement(tag, node));
  }

  /** Where a component is used; `null` when several tags fit. */
  findComponent(use: VueComponentUse): TemplatePosition | null {
    return this.only((tag) => this.fitsComponent(tag, use));
  }

  private only(fits: (tag: TemplateTag) => boolean): TemplatePosition | null {
    const found = this.tags.filter(fits);
    if (found.length !== 1) return null;
    const { loc, children } = found[0].node;
    const { line, column } = loc.start;
    const end = children.at(0)?.loc.start ?? loc.end;
    return { line: line - 1, column: column - 1, lines: end.line - line + 1 };
  }

  private collect(children: TemplateChildNode[], place: Omit<TemplateTag, "node">): void {
    for (const node of children) {
      if (!isElement(node)) continue;
      const tag: TemplateTag = { node, ...place };
      if (node.tagType === ElementTypes.TEMPLATE) {
        const direct = place.direct && !hasDirective(node, "slot");
        this.collect(node.children, { ...place, direct });
        continue;
      }
      this.tags.push(tag);
      if (node.tagType === ElementTypes.ELEMENT) {
        this.collect(node.children, { parent: tag, direct: true, within: place.within });
      } else {
        // `<slot>` (its fallback), Teleport and Suspense are not components.
        const component =
          node.tagType === ElementTypes.COMPONENT && !["Teleport", "Suspense"].includes(node.tag);
        const within = component ? tag : place.within;
        this.collect(node.children, { parent: place.parent, direct: false, within });
      }
    }
  }

  private fitsElement(tag: TemplateTag, node: VueNode): boolean {
    const written = tag.node;
    const dynamic = isDynamic(written);
    if (!dynamic && (written.tagType !== ElementTypes.ELEMENT || written.tag !== node.tag)) {
      return false;
    }
    if (node.fixed && dynamic) return false;
    const fits = node.fixed ? fitsStatic(written, node) : fitsProps(written, node);
    return fits && fitsContent(written, node) && this.fitsPlace(tag, node);
  }

  private fitsComponent(tag: TemplateTag, { names, node }: VueComponentUse): boolean {
    const written = tag.node;
    const known = names.map(pascal);
    const named = known.includes(pascal(written.tag));
    const unnamed = written.tagType === ElementTypes.COMPONENT && known.length === 0;
    if (!named && !unnamed && !isDynamic(written)) return false;
    return fitsProps(written, node) && this.fitsPlace(tag, node);
  }

  /** Each rule only rejects a place the element cannot have. */
  private fitsPlace(tag: TemplateTag, node: VueNode): boolean {
    return this.fitsWithin(tag, node) && this.fitsRoot(tag, node) && this.fitsParent(tag, node);
  }

  private fitsWithin({ within }: TemplateTag, node: VueNode): boolean {
    if (node.within === undefined || (within && isDynamic(within.node))) return true;
    if (!node.within || !within) return !node.within && !within;
    return this.fitsComponent(within, node.within);
  }

  private fitsRoot(tag: TemplateTag, { root }: VueNode): boolean {
    if (!root) return true;
    if (tag.parent || !tag.direct) return false;
    return this.fitsSlot(this.roots, tag, root);
  }

  private fitsParent(tag: TemplateTag, { parent: around }: VueNode): boolean {
    if (!around) return !tag.parent || !tag.direct;
    if (!tag.parent) return !tag.direct;
    // With a component in between, that component decides where its content goes.
    if (!this.fitsElement(tag.parent, around)) return !tag.direct;
    return around.slot < 0 || this.fitsSlot(tag.parent.node.children, tag, around);
  }

  /** Compared by position only when what is written explains all that is rendered. */
  private fitsSlot(
    children: TemplateChildNode[],
    tag: TemplateTag,
    rendered: { slots: string[]; slot: number },
  ): boolean {
    const slots = this.slotsOf(children);
    if (slots?.length !== rendered.slots.length) return true;
    if (!slots.every(({ kind }, i) => kind === null || kind === rendered.slots[i])) return true;
    return slots[rendered.slot].tags.includes(tag.node);
  }

  private slotsOf(children: TemplateChildNode[]): Slot[] | null {
    let slots = this.slots.get(children);
    if (slots === undefined) {
      slots = readSlots(children);
      this.slots.set(children, slots);
    }
    return slots;
  }
}

/** What Vue creates for `children`, in order; `null` when that is not certain. */
function readSlots(children: TemplateChildNode[]): Slot[] | null {
  const slots: Slot[] = [];
  let afterText = false;
  for (const node of children) {
    const isText = node.type === NodeTypes.TEXT || node.type === NodeTypes.INTERPOLATION;
    if (isText) {
      // Vue joins neighbouring text and `{{ }}` in one node.
      if (!afterText) slots.push({ kind: "t", tags: [] });
    } else if (node.type === NodeTypes.COMMENT) {
      slots.push({ kind: "m", tags: [] });
    } else if (!isElement(node)) {
      return null;
    } else if (hasDirective(node, "else", "else-if")) {
      const branches = slots.at(-1);
      // A comment between two branches has no place of its own.
      if (branches?.kind !== null) return null;
      branches.tags.push(...renderedTags(node));
    } else {
      slots.push({ kind: slotKind(node), tags: renderedTags(node) });
    }
    afterText = isText;
  }
  return slots;
}

function slotKind(node: ElementNode): string | null {
  if (hasDirective(node, "for")) return "f";
  if (hasDirective(node, "if") || isDynamic(node)) return null;
  if (node.tagType === ElementTypes.ELEMENT) return `e:${node.tag}`;
  return node.tagType === ElementTypes.COMPONENT ? "c" : "f";
}

function renderedTags(node: ElementNode): ElementNode[] {
  if (node.tagType !== ElementTypes.TEMPLATE) return [node];
  return node.children.filter(isElement).flatMap(renderedTags);
}
