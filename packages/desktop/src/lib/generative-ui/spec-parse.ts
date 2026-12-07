import { applySpecStreamPatch, parseSpecStreamLine, type Spec } from "@json-render/core";
import { z } from "zod";
import {
  cloneJson,
  getAtPointer,
  isPointerAncestor,
  isSafePointer,
} from "@/lib/generative-ui/json-safety";
import { parsePartialJson } from "@/lib/generative-ui/partial-json";
import { sanitizeSpec } from "@/lib/generative-ui/spec-sanitize";

/**
 * Reads a `cadencr-ui` fence: one JSON spec object, or a JSONL stream of RFC
 * 6902 patches (json-render's SpecStream). While the fence is still being
 * written (`streaming`), the readable prefix renders and an unfinished line
 * or value waits for the next delta; once closed, a broken spec is an error
 * the fence shows beside its source, never an exception.
 */
export type ParsedUiSpec =
  | { status: "empty" }
  | { status: "error"; message: string }
  | { status: "ok"; spec: Spec; issues: string[] };

const PATCH_LINE = /^\s*\{\s*"op"\s*:/;
const MAX_SOURCE = 512 * 1024;

// Its length and segments are checked by `isSafePointer` below.
const pointer = z.string();

/** One RFC 6902 operation as json-render applies it: string pointers, never anything else. */
const specPatch = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), path: pointer, value: z.unknown() }),
  z.object({ op: z.literal("replace"), path: pointer, value: z.unknown() }),
  z.object({ op: z.literal("test"), path: pointer, value: z.unknown() }),
  z.object({ op: z.literal("remove"), path: pointer }),
  z.object({ op: z.literal("move"), path: pointer, from: pointer }),
  z.object({ op: z.literal("copy"), path: pointer, from: pointer }),
]);

function isPatchStream(code: string): boolean {
  const firstLine = code.split("\n").find((line) => line.trim().length > 0);
  return firstLine !== undefined && PATCH_LINE.test(firstLine);
}

function readPatchStream(code: string, streaming: boolean, issues: string[]): unknown {
  const lines = code.split("\n");
  // The last line of a fence still being written may be cut mid-object.
  const complete = streaming ? lines.slice(0, -1) : lines;
  const spec: Record<string, unknown> = { root: "", elements: {}, state: {} };
  complete.forEach((line, index) => {
    if (line.trim().length === 0) return;
    const parsed = specPatch.safeParse(parseSpecStreamLine(line));
    if (!parsed.success) {
      issues.push(`Line ${index + 1} is not a JSON patch.`);
      return;
    }
    const patch = parsed.data;
    const pointers = "from" in patch ? [patch.path, patch.from] : [patch.path];
    if (!pointers.every(isSafePointer)) {
      issues.push(`Line ${index + 1} targets a forbidden path.`);
      return;
    }
    if ("from" in patch && isPointerAncestor(patch.from, patch.path)) {
      issues.push(`Line ${index + 1} cannot target a descendant of its own source path.`);
      return;
    }
    try {
      if (patch.op === "copy") {
        // Clone through `cloneJson` so `copy` never aliases live objects or amplifies exponentially.
        const copied = cloneJson(getAtPointer(spec, patch.from));
        if (copied === undefined) return;
        applySpecStreamPatch(spec, { op: "add", path: patch.path, value: copied });
      } else {
        applySpecStreamPatch(spec, patch);
      }
    } catch (error) {
      issues.push(`Line ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  return spec;
}

function readJson(code: string, streaming: boolean): { value: unknown; error: string | null } {
  // A streaming fence is unfinished until the reply settles: read its
  // complete prefix in one pass rather than fail a full parse first.
  if (streaming) return { value: parsePartialJson(code), error: null };
  try {
    return { value: JSON.parse(code), error: null };
  } catch (error) {
    return { value: undefined, error: error instanceof Error ? error.message : String(error) };
  }
}

export function parseUiSpec(code: string, streaming: boolean): ParsedUiSpec {
  const source = code.trim();
  if (source.length === 0) return { status: "empty" };
  if (source.length > MAX_SOURCE) {
    return { status: "error", message: "The interactive UI is too large to render." };
  }
  const issues: string[] = [];
  let raw: unknown;
  if (isPatchStream(source)) {
    raw = readPatchStream(source, streaming, issues);
  } else {
    const { value, error } = readJson(source, streaming);
    if (error !== null) return { status: "error", message: `Invalid JSON: ${error}` };
    raw = value;
  }
  const sanitized = sanitizeSpec(raw, !streaming);
  issues.push(...sanitized.issues);
  if (sanitized.spec === null) {
    return streaming
      ? { status: "empty" }
      : { status: "error", message: 'The spec needs a "root" key and an "elements" map.' };
  }
  if (!Object.hasOwn(sanitized.spec.elements, sanitized.spec.root)) {
    return streaming
      ? { status: "empty" }
      : { status: "error", message: `The root element "${sanitized.spec.root}" is missing.` };
  }
  return { status: "ok", spec: sanitized.spec, issues };
}
