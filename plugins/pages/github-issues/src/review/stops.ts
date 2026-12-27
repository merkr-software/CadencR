import type { PluginPullFile } from "@cadencr/tab-sdk/api";

import { splitPath } from "@/lib/text";
import type { FileNotes } from "./anchors";

/** Something left to read: what an agent found, or a thread nobody resolved. */
export interface Stop {
  path: string;
  line: number;
  /** Finds it on screen. */
  selector: string;
}

export const threadSelector = (id: string): string => `[data-thread="${CSS.escape(id)}"]`;

/** Files as the rail lists them: each folder once. */
export function foldersOf(files: PluginPullFile[]): Map<string, PluginPullFile[]> {
  const folders = new Map<string, PluginPullFile[]>();
  for (const file of files) {
    const { folder } = splitPath(file.path);
    folders.set(folder, [...(folders.get(folder) ?? []), file]);
  }
  return folders;
}

export const byFolder = (files: PluginPullFile[]): PluginPullFile[] =>
  [...foldersOf(files).values()].flat();

/** From top to bottom. */
export function stopsOf(paths: string[], notes: Map<string, FileNotes>): Stop[] {
  return paths.flatMap((path) => {
    const { findings = [], threads = [] } = notes.get(path) ?? {};
    return [
      ...findings.map(({ id, line }) => ({ path, line, selector: `[data-finding="${id}"]` })),
      ...threads
        .filter((thread) => !thread.resolved)
        .map(({ id, line }) => ({
          path,
          line: line ?? 0,
          selector: threadSelector(id),
        })),
    ].sort((a, b) => a.line - b.line);
  });
}
