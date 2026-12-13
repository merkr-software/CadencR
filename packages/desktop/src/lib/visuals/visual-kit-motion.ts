/**
 * Entrance motion: short (at most 600 ms end to end), transform and opacity
 * only, so it never changes the layout or the height the frame reports. It
 * plays on a visual's first paint only, with the app's `fade-up` and
 * `--ease-fluid` (theme.css). `[data-count]` is the bridge's
 * (`visual-bridge-kit.ts`). Everything stops under
 * `prefers-reduced-motion: reduce` and under `html[data-animations="off"]`:
 * the app's animations are off, or the visual painted before
 * (`visual-document.ts`).
 */

/** Delay between siblings of `.reveal-stagger`, and how many get their own step. */
const STAGGER_MS = 40;
const STAGGER_STEPS = 6;

function staggerRules(): string {
  const rules: string[] = [];
  for (let index = 2; index <= STAGGER_STEPS; index += 1) {
    rules.push(
      `.reveal-stagger > :nth-child(${index}) { animation-delay: ${(index - 1) * STAGGER_MS}ms; }`,
    );
  }
  rules.push(
    `.reveal-stagger > :nth-child(n + ${STAGGER_STEPS + 1}) { animation-delay: ${STAGGER_STEPS * STAGGER_MS}ms; }`,
  );
  return rules.join("\n");
}

/** The kit's motion stopped, under `scope` (a selector prefix, possibly empty). */
function stillRules(scope: string): string {
  return [
    `${scope}.reveal, ${scope}.reveal-stagger > *, ${scope}:is(.progress, .bar-inline)::before { animation: none; }`,
    `${scope}.tab-list > button { transition: none; }`,
  ].join("\n");
}

export const KIT_MOTION_CSS = `
:root { --ease-fluid: cubic-bezier(0.32, 0.72, 0, 1); }
@keyframes cadencr-reveal { from { opacity: 0; transform: translateY(4px); } }
@keyframes cadencr-grow { from { transform: scaleX(0); } }
.reveal, .reveal-stagger > * { animation: cadencr-reveal 220ms var(--ease-fluid) both; }
${staggerRules()}
:is(.progress, .bar-inline)::before {
  transform-origin: left;
  animation: cadencr-grow 560ms var(--ease-fluid) both;
}
[data-count] { font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: reduce) {
${stillRules("")}
}
${stillRules('html[data-animations="off"] ')}
`;
