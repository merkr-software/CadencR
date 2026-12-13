import { isToolArgsObject as isRecord } from "@/lib/tool-args";

/**
 * Reading an MCP tool's answer out of its stored `tool_result`, whatever the
 * provider wrapped it in: Claude stores the MCP content array, Codex the whole
 * MCP result (`{content: [...]}`), and either holds the server's response as
 * JSON text inside a `{type: "text", text}` item.
 */

/** Nesting seen in practice is three levels; the cap only guards odd payloads. */
const MAX_UNWRAP_DEPTH = 6;

/**
 * The first JSON object of the result that `matches` (the server's response),
 * unwrapped from its MCP content. Null when the result carries none: an error
 * message, plain text, or another shape.
 */
export function findMcpResponse(
  content: string | undefined,
  matches: (record: Record<string, unknown>) => boolean,
): Record<string, unknown> | null {
  if (!content) return null;
  return findResponse(parseJson(content), matches, 0);
}

/** The text a tool result carries (an error message), unwrapped from its MCP content. */
export function mcpResultText(content: string | undefined): string | null {
  if (!content) return null;
  return firstText(parseJson(content), 0) ?? (content.trim() || null);
}

function findResponse(
  value: unknown,
  matches: (record: Record<string, unknown>) => boolean,
  depth: number,
): Record<string, unknown> | null {
  if (depth > MAX_UNWRAP_DEPTH) return null;
  if (typeof value === "string") return findResponse(parseJson(value), matches, depth + 1);
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findResponse(item, matches, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  if (matches(value)) return value;
  if (typeof value.text === "string") return findResponse(value.text, matches, depth + 1);
  if (value.content !== undefined) return findResponse(value.content, matches, depth + 1);
  return null;
}

function firstText(value: unknown, depth: number): string | null {
  if (depth > MAX_UNWRAP_DEPTH) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const text = firstText(item, depth + 1);
      if (text) return text;
    }
    return null;
  }
  if (!isRecord(value)) return null;
  if (typeof value.text === "string") return value.text.trim() || null;
  return value.content !== undefined ? firstText(value.content, depth + 1) : null;
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Not JSON: an error message or plain text carries no response.
    return undefined;
  }
}
