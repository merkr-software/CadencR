import type { ReadFileResponse } from "@/api/generated";

/**
 * Build a `ReadFileResponse` from freshly-saved text so the read-file query
 * cache can be reconciled without a refetch. Shared with `useExcalidrawSave`.
 */
export function readFileResponseFromContent(
  content: string,
  revision: string,
  lineCount?: number,
  previous?: Pick<ReadFileResponse, "origin" | "readonly" | "remapped" | "resolved_path">,
): ReadFileResponse {
  const line_count = lineCount ?? countLines(content);
  return {
    content,
    revision,
    line_count,
    large: false,
    resolved_path: previous?.resolved_path ?? "",
    origin: previous?.origin ?? "workspace",
    readonly: previous?.readonly ?? false,
    remapped: previous?.remapped ?? false,
  };
}

function countLines(content: string): number {
  const lines = content.split(/\r\n|\r|\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}
