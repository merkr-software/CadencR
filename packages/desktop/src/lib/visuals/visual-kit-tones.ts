/**
 * One tone vocabulary for every kit component (badges, tinted cards,
 * callouts, bars, dots, steps) and for `cadencr.spark`: each tone names the
 * theme token that colors it, so visuals follow the live theme.
 */
export const VISUAL_TONES = {
  success: "--acc-green",
  warning: "--acc-yellow",
  danger: "--acc-red",
  info: "--acc-cyan",
  primary: "--primary",
  muted: "--muted-foreground",
} as const;

export type VisualTone = keyof typeof VISUAL_TONES;

/** Step states (`.steps > li`, `.status-dot`) and the tone each one paints with. */
export const VISUAL_STEP_STATES = {
  done: "success",
  active: "primary",
  blocked: "danger",
  todo: "muted",
} as const satisfies Record<string, VisualTone>;

/** Components whose tone class sets `--tone`; their own rules read it. */
const TONED = ".badge, .tint, .callout, .progress, .bar-inline, .status-dot, .hero-value";
const STATED = [".status-dot", ".steps > li"];

function toneRules(): string {
  const tones = Object.entries(VISUAL_TONES).map(
    ([tone, token]) => `:is(${TONED}).${tone} { --tone: var(${token}); }`,
  );
  // One rule per selector: `:is()` would give the dot the list item's specificity.
  const states = STATED.flatMap((selector) =>
    Object.entries(VISUAL_STEP_STATES).map(
      ([state, tone]) => `${selector}.${state} { --tone: var(${VISUAL_TONES[tone]}); }`,
    ),
  );
  // States first: on a `.status-dot`, where a state and a tone rule weigh the
  // same, an explicit tone class wins. A step item takes its state's tone only.
  return [...states, ...tones].join("\n");
}

export const KIT_TONE_CSS = toneRules();
