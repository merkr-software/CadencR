import type { ReadFileResponse } from "@/api/generated";

export type ReadFileAccessMetadata = Pick<
  ReadFileResponse,
  "origin" | "readonly" | "remapped" | "resolved_path"
>;

/**
 * Build a `ReadFileResponse` from freshly-saved text so the read-file query
 * cache can be reconciled without a refetch. Shared with `useExcalidrawSave`
 * and `useSaveAsDialog`.
 *
 * Requires known access metadata (`previous`) with a non-empty `resolved_path`
 * so we never fabricate `origin: "workspace"` (which could briefly spin up LSP
 * on an external file); when the cache entry was evicted, return `undefined`
 * and let `invalidateQueries` refetch real metadata from the service.
 */
export function readFileResponseFromContent(
  content: string,
  revision: string,
  lineCount: number | undefined,
  previous: ReadFileAccessMetadata | undefined,
): ReadFileResponse | undefined {
  if (!previous || !previous.resolved_path) return undefined;
  const line_count = lineCount ?? countLines(content);
  return {
    content,
    revision,
    line_count,
    large: false,
    resolved_path: previous.resolved_path,
    origin: previous.origin,
    readonly: previous.readonly,
    remapped: previous.remapped,
  };
}

function countLines(content: string): number {
  const lines = content.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}
