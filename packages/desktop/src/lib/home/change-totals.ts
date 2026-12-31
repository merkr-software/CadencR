import type { ChangedFile } from "@/api/generated";

export interface ChangeTotals {
  files: number;
  additions: number;
  deletions: number;
  /** Some files' lines are not counted: `additions` is what is known. */
  partial: boolean;
}

/** What a list of changed files adds up to; a folded folder counts for the files it holds. */
export function changeTotals(files: readonly ChangedFile[]): ChangeTotals {
  const totals: ChangeTotals = { files: 0, additions: 0, deletions: 0, partial: false };
  for (const file of files) {
    totals.files += file.folded_files ?? 1;
    totals.additions += file.additions;
    totals.deletions += file.deletions;
    totals.partial ||= file.line_count_unavailable ?? false;
  }
  return totals;
}
