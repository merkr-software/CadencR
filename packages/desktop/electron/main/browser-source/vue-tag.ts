import { NodeTypes, type ElementNode, type TemplateChildNode } from "@vue/compiler-dom";

import type { VueNode } from "./probe-schema";

/**
 * Could this tag of a template have rendered that element? Every rule is a
 * necessary condition: `true` proves nothing alone, but a tag that is the only
 * one left is the right one.
 */

/** Names Vue adds to an element without them being written on its tag. */
const ADDED = /^(?:on|key$|ref$|ref_|modelValue$|\w*[mM]odifiers$|innerHTML$|textContent$)/;
/** Written on a tag, never passed as they are. */
const NOT_PASSED = new Set(["key", "ref", "is", "slot"]);
/** Directives that add no attribute. `bind` is read name by name. */
const SILENT = new Set(["on", "if", "else", "else-if", "for", "slot", "show", "text", "html"]);

export const camel = (name: string): string =>
  name.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase());

/** `<component :is>` and `is="vue:…"` render a tag that is not written there. */
export function isDynamic(tag: ElementNode): boolean {
  return (
    /^component$/i.test(tag.tag) ||
    tag.props.some(
      (p) =>
        p.type === NodeTypes.ATTRIBUTE && p.name === "is" && p.value?.content.startsWith("vue:"),
    )
  );
}

/** Addresses of files: compilers turn them into the ones the page loads. */
const ASSET = /^(?:src|srcset|poster|(?:xlink[:H])?href)$/i;

/** Whether `actual` can be what the page shows for the attribute written so. */
function isSameText(tag: ElementNode, name: string, written: string, actual: string): boolean {
  if (actual === written) return true;
  if (!ASSET.test(name) || tag.tag === "a" || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(written))
    return false;
  return !written.startsWith("/") || actual.endsWith(written);
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

export function isElement(node: TemplateChildNode): node is ElementNode {
  return node.type === NodeTypes.ELEMENT;
}

export function hasDirective(tag: ElementNode, ...names: string[]): boolean {
  return tag.props.some((p) => p.type === NodeTypes.DIRECTIVE && names.includes(p.name));
}

/**
 * The attribute names a tag writes; `open` when it can add others, `spread`
 * when an object can also replace the ones written.
 */
function writtenNames(tag: ElementNode): { names: Set<string>; open: boolean; spread: boolean } {
  const names = new Set<string>();
  let open = false;
  let spread = false;
  for (const prop of tag.props) {
    if (prop.type === NodeTypes.ATTRIBUTE) {
      names.add(camel(prop.name));
    } else if (prop.name === "bind") {
      const { arg } = prop;
      const readable =
        arg?.type === NodeTypes.SIMPLE_EXPRESSION && arg.isStatic && prop.modifiers.length === 0;
      if (readable) names.add(camel(arg.content));
      else open = spread = true;
    } else if (!SILENT.has(prop.name)) {
      open = true;
    }
  }
  return { names, open, spread };
}

export function fitsProps(tag: ElementNode, node: VueNode): boolean {
  const given = new Map(node.props.list.map(([name, value]) => [camel(name), value]));
  const inherited = new Set(node.inherited.map(camel));
  const { names, open, spread } = writtenNames(tag);
  if (node.props.complete) {
    for (const name of names) if (!NOT_PASSED.has(name) && !given.has(name)) return false;
  }
  if (!open) {
    for (const name of given.keys()) {
      if (!ADDED.test(name) && !names.has(name) && !inherited.has(name)) return false;
    }
  }
  return tag.props.every((prop) => {
    if (prop.type !== NodeTypes.ATTRIBUTE) return true;
    const name = camel(prop.name);
    const actual = given.get(name);
    if (NOT_PASSED.has(name) || name === "style" || actual == null) return true;
    const text = prop.value?.content ?? "";
    if (name === "class") {
      const classes = new Set(actual.split(/\s+/));
      return text.split(/\s+/).every((token) => token === "" || classes.has(token));
    }
    return spread || inherited.has(name) || isSameText(tag, name, text, actual);
  });
}

/** The pieces of text a tag writes, or `null` when it holds other tags. */
function writtenText(tag: ElementNode): string[] | null {
  const pieces: string[] = [];
  for (const child of tag.children) {
    if (child.type === NodeTypes.TEXT) pieces.push(collapse(child.content));
    else if (child.type !== NodeTypes.INTERPOLATION) return null;
  }
  return pieces;
}

export function fitsContent(tag: ElementNode, node: VueNode): boolean {
  if (hasDirective(tag, "text", "html")) return true;
  if (tag.children.length === 0) return node.content === "none";
  if (tag.children.some(isElement) && node.content === "text") return false;
  if (node.text === null) return true;
  const pieces = writtenText(tag);
  if (!pieces) return false;
  const actual = collapse(node.text);
  if (tag.children.every((child) => child.type === NodeTypes.TEXT)) {
    return actual === pieces.join("");
  }
  let from = 0;
  return pieces.every((piece) => {
    const at = actual.indexOf(piece, from);
    from = at + piece.length;
    return at >= 0;
  });
}

/** Static HTML has nothing computed: it is compared whole. */
export function fitsStatic(tag: ElementNode, node: VueNode): boolean {
  const actual = new Map(node.props.list.filter(([name]) => !name.startsWith("data-v-")));
  if (tag.props.length !== actual.size) return false;
  const same = tag.props.every((prop) => {
    if (prop.type !== NodeTypes.ATTRIBUTE) return false;
    const text = actual.get(prop.name);
    if (text === undefined) return false;
    if (text === null) return true;
    return isSameText(tag, prop.name, collapse(prop.value?.content ?? ""), collapse(text));
  });
  return same && (node.text === null || writtenText(tag)?.join("") === collapse(node.text));
}
