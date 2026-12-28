import { foldText, queryTokens } from "@/lib/command-palette/palette-score";
import type { UiTranslator } from "@/lib/i18n/ui";
import type { Guide } from "./guide-types";

/**
 * The guides that hold every word of `query`, accents and case aside, in what
 * they say: their title and description, or one of their steps.
 */
export function searchGuides(guides: readonly Guide[], query: string, t: UiTranslator): Guide[] {
  const words = queryTokens(query);
  if (words.length === 0) return [...guides];
  return guides.filter((guide) => {
    const { title, description } = guide.copy(t);
    const steps = guide.steps.map((step) => step.copy(t));
    const text = foldText(
      [title, description, ...steps.flatMap((step) => [step.title, step.body])].join("\n"),
    );
    return words.every((word) => text.includes(word));
  });
}
