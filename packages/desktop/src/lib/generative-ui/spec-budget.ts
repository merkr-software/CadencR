import {
  resolveRepeatItemStatePath,
  resolveRepeatStatePath,
  type Spec,
  type StateModel,
} from "@json-render/core";
import { getAtPointer } from "@/lib/generative-ui/json-safety";

/** The most element instances one widget may mount, its `repeat`s expanded. */
export const MAX_RENDERED_ELEMENTS = 2_000;

/**
 * How many instances json-render mounts for `spec` over `state`, counted up
 * to `limit + 1`. The sanitizer bounds the element tree, but each `repeat`
 * draws its children once per item of its array, and nested repeats
 * multiply: a small spec over a few short arrays can still ask for millions.
 * Each item counts on its own (json-render mounts a scope for it even with
 * no children), and hidden elements count too, since visibility changes
 * with the state.
 */
export function renderedElementCount(
  spec: Spec,
  state: StateModel,
  limit = MAX_RENDERED_ELEMENTS,
): number {
  let count = 0;
  // `basePath`: the item the nearest enclosing repeat is drawing, as json-render scopes it.
  const visit = (key: string, basePath: string | undefined): void => {
    if (count > limit || !Object.hasOwn(spec.elements, key)) return;
    const element = spec.elements[key];
    count += 1;
    const children = element.children ?? [];
    if (!element.repeat) {
      for (const child of children) visit(child, basePath);
      return;
    }
    const path = resolveRepeatStatePath(element.repeat.statePath, basePath);
    if (path === undefined) return;
    const items = getAtPointer(state, path);
    if (!Array.isArray(items)) return;
    for (let index = 0; index < items.length && count <= limit; index++) {
      count += 1;
      const itemPath = resolveRepeatItemStatePath(path, index);
      for (const child of children) visit(child, itemPath);
    }
  };
  visit(spec.root, undefined);
  return count;
}
