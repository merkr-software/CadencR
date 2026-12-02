/** Trim a label draft to a stored value, treating blank input as "no label". */
export function normalizeLabel(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Labels in the user's alphabetical order (for label autocomplete). */
export function sortLabels(labels: readonly string[]): string[] {
  return [...labels].sort((a, b) => a.localeCompare(b));
}
