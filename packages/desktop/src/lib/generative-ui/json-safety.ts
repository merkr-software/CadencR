/**
 * JSON helpers for agent-written `cadencr-ui` data: every object is rebuilt
 * from own enumerable keys, so a spec cannot reach a prototype, and every
 * level is bounded, so it cannot exhaust the renderer.
 */

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const MAX_DEPTH = 32;
const MAX_ARRAY_ITEMS = 1_000;
const MAX_OBJECT_KEYS = 500;
const MAX_STRING = 100_000;
const MAX_TOTAL_NODES = 5_000;

interface CloneBudget {
  remaining: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether `text` holds a C0 or C1 control character (newline, carriage
 * return, escape, DEL…): agent text that becomes a path or a terminal
 * command may not carry any, since it would act unseen.
 */
export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

/** A JSON Pointer that never walks into a prototype. */
export function isSafePointer(path: string): boolean {
  if (path.length > 1_024) return false;
  return pointerSegments(path).every((segment) => !isForbiddenKey(segment));
}

/** Whether `descendant` is the same pointer as `ancestor`, or nested beneath it. */
export function isPointerAncestor(ancestor: string, descendant: string): boolean {
  const parent = pointerSegments(ancestor);
  const child = pointerSegments(descendant);
  return (
    parent.length <= child.length && parent.every((segment, index) => child[index] === segment)
  );
}

/** A bounded, cycle-safe, prototype-free copy of a JSON value; `undefined` for anything else. */
export function cloneJson(value: unknown, depth = 0): unknown {
  return cloneJsonBounded(value, depth, { remaining: MAX_TOTAL_NODES }, new Set());
}

function cloneJsonBounded(
  value: unknown,
  depth: number,
  budget: CloneBudget,
  ancestors: Set<object>,
): unknown {
  if (budget.remaining <= 0) return undefined;
  budget.remaining -= 1;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string")
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  if (depth >= MAX_DEPTH) return undefined;
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return undefined;
    ancestors.add(value);
    const items: unknown[] = [];
    for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
      if (budget.remaining <= 0) break;
      const cloned = cloneJsonBounded(item, depth + 1, budget, ancestors);
      if (cloned !== undefined) items.push(cloned);
    }
    ancestors.delete(value);
    return items;
  }
  if (!isRecord(value)) return undefined;
  if (ancestors.has(value)) return undefined;
  ancestors.add(value);
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, MAX_OBJECT_KEYS)) {
    if (budget.remaining <= 0) break;
    if (isForbiddenKey(key)) continue;
    const cloned = cloneJsonBounded(item, depth + 1, budget, ancestors);
    if (cloned !== undefined) copy[key] = cloned;
  }
  ancestors.delete(value);
  return copy;
}

export function cloneRecord(value: unknown): Record<string, unknown> {
  const cloned = cloneJson(value);
  return isRecord(cloned) ? cloned : {};
}

/** JSON Pointer segments of `path` (RFC 6901 unescaped). */
function pointerSegments(path: string): string[] {
  if (path === "" || path === "/") return [];
  const raw = path.startsWith("/") ? path.slice(1) : path;
  return raw.split("/").map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));
}

export function getAtPointer(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const segment of pointerSegments(path)) {
    if (Array.isArray(current)) current = current[Number.parseInt(segment, 10)];
    else if (isRecord(current) && Object.hasOwn(current, segment)) current = current[segment];
    else return undefined;
  }
  return current;
}

/** An immutable write at `path`, sharing untouched branches; refuses unsafe paths. */
export function setAtPointer(
  root: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  if (!isSafePointer(path)) return root;
  const segments = pointerSegments(path);
  if (segments.length === 0) return isRecord(value) ? value : root;
  return writeSegments(root, segments, value) as Record<string, unknown>;
}

function writeSegments(node: unknown, segments: string[], value: unknown): unknown {
  const [head, ...rest] = segments;
  const nextIsIndex = rest.length > 0 && /^(\d+|-)$/.test(rest[0]);
  if (Array.isArray(node)) {
    const copy = [...node];
    const index = head === "-" ? copy.length : Number.parseInt(head, 10);
    if (!Number.isInteger(index) || index < 0 || index > copy.length) return node;
    copy[index] =
      rest.length === 0
        ? value
        : writeSegments(copy[index] ?? (nextIsIndex ? [] : {}), rest, value);
    return copy;
  }
  const record: Record<string, unknown> = isRecord(node) ? { ...node } : {};
  const child = Object.hasOwn(record, head) ? record[head] : undefined;
  record[head] =
    rest.length === 0
      ? value
      : writeSegments(
          typeof child === "object" && child !== null ? child : nextIsIndex ? [] : {},
          rest,
          value,
        );
  return record;
}
