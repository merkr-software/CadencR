import { hasControlCharacter } from "@/lib/generative-ui/json-safety";

/**
 * Where an `openFile` action from agent-written UI may point: a file inside
 * the conversation's workspace. The path comes from the agent (and so from
 * anything that reached its context), so it is normalized here and refused
 * when it is a URL, a home-relative path, or climbs out of the workspace.
 */
export type WorkspacePathCheck = { ok: true; path: string } | { ok: false; reason: string };

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Resolves `.` and `..`; `null` when `..` climbs above the start. */
function normalizeSegments(segments: readonly string[]): string[] | null {
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved;
}

export function checkWorkspacePath(raw: string, root: string | undefined): WorkspacePathCheck {
  const path = raw.trim().replace(/\\/g, "/");
  if (path.length === 0) return { ok: false, reason: "empty path" };
  if (hasControlCharacter(path)) return { ok: false, reason: "invalid characters" };
  if (URL_SCHEME.test(path)) return { ok: false, reason: "not a file path" };
  if (path.startsWith("~")) return { ok: false, reason: "outside the workspace" };
  if (!path.startsWith("/")) {
    const segments = normalizeSegments(path.split("/"));
    if (segments === null || segments.length === 0) {
      return { ok: false, reason: "outside the workspace" };
    }
    return { ok: true, path: segments.join("/") };
  }
  if (!root) return { ok: false, reason: "workspace not resolved yet" };
  const rootSegments = normalizeSegments(root.replace(/\\/g, "/").split("/"));
  const segments = normalizeSegments(path.split("/"));
  if (rootSegments === null || segments === null) {
    return { ok: false, reason: "outside the workspace" };
  }
  const inside =
    segments.length > rootSegments.length &&
    rootSegments.every((segment, index) => segments[index] === segment);
  if (!inside) return { ok: false, reason: "outside the workspace" };
  return { ok: true, path: segments.slice(rootSegments.length).join("/") };
}
