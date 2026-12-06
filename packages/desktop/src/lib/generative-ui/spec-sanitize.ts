import type { ActionBinding, Spec, UIElement } from "@json-render/core";
import { ALLOWED_ACTIONS, LOCAL_ACTIONS } from "@/lib/generative-ui/catalog-actions";
import {
  cloneJson,
  cloneRecord,
  isForbiddenKey,
  isRecord,
  isSafePointer,
} from "@/lib/generative-ui/json-safety";

/**
 * Turns whatever an agent wrote into a spec the renderer can always draw:
 * bounded in size and depth, free of cycles, with only allowlisted actions
 * bound to user events. Nothing here throws; what is dropped is reported.
 */

const MAX_ELEMENTS = 300;
const MAX_TREE_NODES = 800;
const MAX_DEPTH = 24;
const MAX_CHILDREN = 100;
const MAX_STATE_CHARS = 256 * 1024;
const MAX_KEY = 120;

export interface SanitizedSpec {
  spec: Spec | null;
  issues: string[];
}

function shortString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

function sanitizeBinding(raw: unknown, allowed: ReadonlySet<string>, issues: string[]) {
  if (!isRecord(raw)) return null;
  const action = shortString(raw.action, 60);
  if (action === null || !allowed.has(action)) {
    issues.push(`Dropped action "${String(raw.action)}": not allowed here.`);
    return null;
  }
  const binding: ActionBinding = { action };
  if (isRecord(raw.params)) binding.params = cloneRecord(raw.params) as ActionBinding["params"];
  if (raw.preventDefault === true) binding.preventDefault = true;
  // A follow-up may only write the widget's own state: no navigation and no
  // second agent or IDE action behind the first one's back.
  for (const key of ["onSuccess", "onError"] as const) {
    const followUp = raw[key];
    if (!isRecord(followUp)) continue;
    if (isRecord(followUp.set)) binding[key] = { set: cloneRecord(followUp.set) };
    else {
      const chained = sanitizeBinding(followUp, LOCAL_ACTIONS, issues);
      if (chained) binding[key] = { action: chained.action, params: chained.params };
    }
  }
  return binding;
}

function sanitizeBindings(
  raw: unknown,
  allowed: ReadonlySet<string>,
  issues: string[],
  keyIsPointer: boolean,
): Record<string, ActionBinding | ActionBinding[]> | undefined {
  if (!isRecord(raw)) return undefined;
  const result: Record<string, ActionBinding | ActionBinding[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isForbiddenKey(key) || key.length > 200) continue;
    if (keyIsPointer && !isSafePointer(key)) continue;
    const list = (Array.isArray(value) ? value : [value])
      .slice(0, 8)
      .map((binding) => sanitizeBinding(binding, allowed, issues))
      .filter((binding): binding is ActionBinding => binding !== null);
    if (list.length > 0) result[key] = list.length === 1 ? list[0] : list;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * The field json-render reads off each repeated item for its React key. It
 * reads it with `item[key]`, so a name every object inherits (`constructor`,
 * `toString`…) would give every row the same key.
 */
function sanitizeRepeatKey(raw: unknown, issues: string[]): string | undefined {
  const key = shortString(raw, MAX_KEY);
  if (key === null) return undefined;
  if (key in Object.prototype) {
    issues.push(`Ignored the repeat key "${key}": every item inherits it.`);
    return undefined;
  }
  return key;
}

function sanitizeRepeat(raw: unknown, issues: string[]): UIElement["repeat"] {
  if (!isRecord(raw)) return undefined;
  const key = sanitizeRepeatKey(raw.key, issues);
  if (typeof raw.statePath === "string" && isSafePointer(raw.statePath)) {
    return { statePath: raw.statePath, key };
  }
  const item = isRecord(raw.statePath) ? raw.statePath.$item : undefined;
  if (typeof item === "string" && isSafePointer(item)) {
    return { statePath: { $item: item }, key };
  }
  return undefined;
}

/** Models often nest `on` / `visible` / `repeat` / `watch` in props: lift them out. */
function liftElementFields(raw: Record<string, unknown>, props: Record<string, unknown>) {
  const fields: Record<string, unknown> = {};
  for (const key of ["on", "visible", "repeat", "watch"] as const) {
    fields[key] = raw[key] ?? props[key];
    delete props[key];
  }
  return fields;
}

function sanitizeElement(raw: unknown, issues: string[]): UIElement | null {
  if (!isRecord(raw)) return null;
  const type = shortString(raw.type, 60);
  if (type === null) return null;
  const props = cloneRecord(raw.props);
  const fields = liftElementFields(raw, props);
  const children = Array.isArray(raw.children)
    ? raw.children
        .slice(0, MAX_CHILDREN)
        .filter((child): child is string => typeof child === "string" && child.length <= MAX_KEY)
    : [];
  const element: UIElement = { type, props, children };
  const visible = cloneJson(fields.visible);
  if (visible !== undefined) element.visible = visible as UIElement["visible"];
  const repeat = sanitizeRepeat(fields.repeat, issues);
  if (repeat) element.repeat = repeat;
  const on = sanitizeBindings(fields.on, ALLOWED_ACTIONS, issues, false);
  if (on) element.on = on;
  // A watcher fires without a click, so it may only touch the widget's state.
  const watch = sanitizeBindings(fields.watch, LOCAL_ACTIONS, issues, true);
  if (watch) element.watch = watch;
  return element;
}

function sanitizeState(raw: unknown, issues: string[]): Record<string, unknown> | undefined {
  if (raw === undefined) return undefined;
  const state = cloneRecord(raw);
  if (JSON.stringify(state).length > MAX_STATE_CHARS) {
    issues.push("Dropped the initial state: it is too large.");
    return {};
  }
  return state;
}

/**
 * Keeps the part of the element graph reachable from the root as a bounded
 * tree: a child naming one of its ancestors (a cycle) is dropped, and so is
 * everything past the depth and node budgets. `pruneMissing` also drops
 * children that do not exist (a finished spec); a streaming one keeps them,
 * since they may still arrive.
 */
function pruneTree(
  root: string,
  elements: Record<string, UIElement>,
  pruneMissing: boolean,
  issues: string[],
): Record<string, UIElement> {
  // Null-prototype: json-render reads children as `elements[key]`, so a
  // child named `toString` must find nothing, not an inherited function.
  const kept: Record<string, UIElement> = Object.create(null);
  let budget = MAX_TREE_NODES;
  const visit = (key: string, ancestors: ReadonlySet<string>, depth: number): void => {
    if (!Object.hasOwn(elements, key) || budget <= 0) return;
    const element = elements[key];
    budget -= 1;
    const path = new Set(ancestors).add(key);
    const children = (element.children ?? []).filter((child) => {
      if (path.has(child)) {
        issues.push(`Dropped a cycle at "${child}".`);
        return false;
      }
      return !pruneMissing || Object.hasOwn(elements, child);
    });
    const allowed = depth >= MAX_DEPTH ? [] : children;
    kept[key] = { ...element, children: allowed };
    for (const child of allowed) visit(child, path, depth + 1);
  };
  visit(root, new Set(), 0);
  if (budget <= 0) issues.push("The UI is too large: only part of it is shown.");
  return kept;
}

export function sanitizeSpec(raw: unknown, complete: boolean): SanitizedSpec {
  const issues: string[] = [];
  if (!isRecord(raw)) return { spec: null, issues };
  const root = shortString(raw.root, MAX_KEY);
  if (root === null || !isRecord(raw.elements)) return { spec: null, issues };
  const elements: Record<string, UIElement> = {};
  for (const [key, value] of Object.entries(raw.elements).slice(0, MAX_ELEMENTS)) {
    if (isForbiddenKey(key) || key.length > MAX_KEY) continue;
    const element = sanitizeElement(value, issues);
    if (element) elements[key] = element;
  }
  if (Object.keys(raw.elements).length > MAX_ELEMENTS) {
    issues.push(`Only the first ${MAX_ELEMENTS} elements are shown.`);
  }
  const spec: Spec = { root, elements: pruneTree(root, elements, complete, issues) };
  const state = sanitizeState(raw.state, issues);
  if (state) spec.state = state;
  return { spec, issues };
}
