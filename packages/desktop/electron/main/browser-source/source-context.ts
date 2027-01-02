import type {
  BrowserElementSource,
  BrowserSourceLocation,
} from "../../../src/shared/browser-source";
import { relocateLine } from "./relocate-line";
import type { ScriptPositions } from "./script-positions";
import {
  isLibraryPath,
  openWorkspaceFile,
  type ConversationFolder,
  type WorkspaceFile,
} from "./workspace-file";

/**
 * What is known of the code that created an element:
 * - `found`: a file of the conversation's checkout;
 * - `elsewhere`: a dependency, or a component that can have returned what it was
 *   given. The code that uses it is the one to show;
 * - `unknown`: anything else, another folder included. Nothing is shown.
 */
export type Origin =
  | { kind: "found"; location: BrowserSourceLocation }
  | { kind: "elsewhere" }
  | { kind: "unknown" };

export const ELSEWHERE: Origin = { kind: "elsewhere" };
export const UNKNOWN: Origin = { kind: "unknown" };

/** What a framework tells of an element, and of the components around it. */
export interface ElementOrigins {
  framework: BrowserElementSource["framework"];
  /** The component that renders the element. */
  component?: string;
  /** The element stands for its component: where that one is used comes first. */
  outer: boolean;
  own: Origin;
  /** The component that renders the element, then the one that uses it, … */
  owners: {
    component?: string;
    /** It received something where it is used: that place says something. */
    given: boolean;
    origin: () => Promise<Origin>;
  }[];
}

export interface SourceContext {
  positions: ScriptPositions;
  folder: ConversationFolder;
}

/** A place in the file as it is on disk, 0-based. */
export interface Place {
  line: number;
  column: number;
}

export type Located = Place | "mismatch" | "elsewhere" | null;

/** What the page loaded of a file, and where the element is in it. */
interface LoadedPlace {
  content: string;
  /** See `OriginalPosition.loadedAt`. */
  loadedAt: number | null;
  /** 0-based. */
  line: number;
  /** How many lines must be unchanged from there. */
  lines?: number;
}

/** Where a line the page loaded is now; `null` when that is not certain. */
export function currentLine(file: WorkspaceFile, loaded: LoadedPlace): number | null {
  // A map read apart from its script may already describe a newer file.
  if (loaded.loadedAt !== null && file.modifiedAt > loaded.loadedAt) return null;
  return relocateLine(loaded.content, file.content, loaded.line, loaded.lines);
}

/**
 * A text that is not the project's own file is the page's word. Parsers slow
 * down a lot on twisted code, so only a short one is read.
 */
const MAX_CLAIMED_LENGTH = 100_000;

export function isReadable(file: WorkspaceFile, loaded: string): boolean {
  return loaded === file.content || loaded.length <= MAX_CLAIMED_LENGTH;
}

/** Whether lines of the file are still those the page loaded. */
export function isAsLoaded(
  file: WorkspaceFile,
  loaded: Pick<LoadedPlace, "content" | "loadedAt">,
  line: number,
  lines: number,
): boolean {
  if (loaded.loadedAt !== null && file.modifiedAt > loaded.loadedAt) return false;
  return relocateLine(file.content, loaded.content, line, lines) !== null;
}

/**
 * Checks a claimed file, then asks `locate` for the place in it: `null` when
 * only the file is certain, `"mismatch"` when the code there is not the
 * element's, `"elsewhere"` when it can be another file's. Nothing is read or parsed for a file that is not the project's.
 */
export async function originIn(
  { folder }: SourceContext,
  claimed: string,
  locate: (file: WorkspaceFile) => Promise<Located>,
): Promise<Origin> {
  if (isLibraryPath(claimed)) return ELSEWHERE;
  const file = await openWorkspaceFile(folder, claimed);
  if (!file) return UNKNOWN;
  const place = await locate(file);
  if (place === "mismatch") return UNKNOWN;
  if (place === "elsewhere") return ELSEWHERE;
  const { path } = file;
  const location = place
    ? { path, line: place.line + 1, column: place.column + 1 }
    : { path, line: null, column: null };
  return { kind: "found", location };
}

/**
 * A page-supplied name is only kept when it reads as an identifier. `_c3` is
 * what React Refresh calls a component the code gives no name.
 */
export function plainName(name: string | undefined): string | undefined {
  return name && /^(?!_c\d*$)[A-Za-z_$][\w$.]*$/.test(name) ? name : undefined;
}

/** Keeps what `read` makes of a text for as long as the selection lasts. */
export function oncePerText<T>(
  read: (text: string) => T,
): (context: SourceContext, text: string) => T {
  const caches = new WeakMap<SourceContext, Map<string, { value: T }>>();
  return (context, text) => {
    const cache = caches.get(context) ?? new Map<string, { value: T }>();
    caches.set(context, cache);
    const known = cache.get(text) ?? { value: read(text) };
    cache.set(text, known);
    return known.value;
  };
}
