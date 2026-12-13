/**
 * The kit's building blocks for reports, plans and dashboards: layout
 * helpers, hero numbers, tinted surfaces, callouts, bars, step timelines,
 * key/value lists, legends, tabs and icons. Colors come from `--tone`
 * (`visual-kit-tones.ts`), so every block follows the live theme.
 */

/** Knocked out of a done/blocked step marker. Data URLs pass the frame's CSP. */
const CHECK_MASK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E")`;
const CROSS_MASK = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3.4' stroke-linecap='round'%3E%3Cpath d='M17 7 7 17M7 7l10 10'/%3E%3C/svg%3E")`;

const LAYOUT_CSS = `
.stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.stack > :is(h1, h2, h3, p, .section-title) { margin: 0; }
.split {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, max(274px, calc((100% - 12px) / 2))), 1fr));
}
.split > * { min-width: 0; }
.section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 8px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: color-mix(in oklab, var(--foreground) 62%, transparent);
}
.hero { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.hero-label { font-size: 12px; font-weight: 500; color: var(--muted-foreground); }
.hero-value {
  font-size: 34px;
  font-weight: 650;
  line-height: 1.1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--foreground);
}
.hero-value:is(.success, .warning, .danger, .info, .primary) { color: var(--tone); }
.hero-note { font-size: 12px; color: var(--muted-foreground); }
.tint {
  --tone: var(--primary);
  background: color-mix(in oklab, var(--tone) 7%, var(--card));
  border-color: color-mix(in oklab, var(--tone) 30%, var(--border));
}
.callout {
  --tone: var(--acc-cyan);
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid color-mix(in oklab, var(--tone) 32%, var(--border));
  background: color-mix(in oklab, var(--tone) 8%, transparent);
}
.callout > [data-icon] { flex: none; margin-top: 2px; font-size: 15px; color: var(--tone); }
.callout > :not([data-icon]) { flex: 1; min-width: 0; }
.callout :is(p, ul, ol):last-child { margin-bottom: 0; }
:is(.tint, .callout).muted { color: var(--foreground); }
.kv {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 16px;
  margin: 0;
}
.kv > dt { color: var(--muted-foreground); }
.kv > dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  font-size: 12px;
  color: var(--muted-foreground);
}
.swatch { display: inline-flex; align-items: center; gap: 6px; }
.swatch::before {
  content: "";
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: var(--c, var(--primary));
}
[data-icon] { display: inline-flex; font-style: normal; line-height: 1; vertical-align: -0.14em; }
[data-icon] > svg { width: 1em; height: 1em; flex: none; }
`;

const METER_CSS = `
.progress {
  --tone: var(--primary);
  position: relative;
  display: block;
  height: 6px;
  overflow: hidden;
  border-radius: 9999px;
  background: color-mix(in oklab, var(--foreground) 9%, transparent);
}
.bar-inline {
  --tone: var(--primary);
  position: relative;
  display: inline-block;
  width: 72px;
  max-width: 100%;
  height: 4px;
  margin-inline-end: 6px;
  overflow: hidden;
  vertical-align: middle;
  border-radius: 9999px;
  background: color-mix(in oklab, var(--foreground) 9%, transparent);
}
:is(.progress, .bar-inline)::before {
  content: "";
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--value, 0%);
  max-width: 100%;
  border-radius: inherit;
  background: var(--tone);
}
.status-dot {
  --tone: var(--muted-foreground);
  display: inline-block;
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 9999px;
  background: var(--tone);
  vertical-align: 1px;
}
.status-dot.active { box-shadow: 0 0 0 3px color-mix(in oklab, var(--tone) 22%, transparent); }
`;

const STEPS_CSS = `
.steps { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.steps > li {
  --tone: var(--muted-foreground);
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 12px;
  align-content: start;
  min-height: 20px;
  padding: 0 0 16px 28px;
}
.steps > li:last-child { padding-bottom: 0; }
.steps > li::before {
  content: "";
  position: absolute;
  left: 0;
  top: 2px;
  width: 16px;
  height: 16px;
  border-radius: 9999px;
  border: 1.5px solid color-mix(in oklab, var(--muted-foreground) 55%, transparent);
}
.steps > li::after {
  content: "";
  position: absolute;
  left: 7.5px;
  top: 22px;
  bottom: 4px;
  width: 1px;
  background: var(--border);
}
.steps > li:last-child::after { display: none; }
.steps > li.done::after { background: color-mix(in oklab, var(--tone) 45%, var(--border)); }
.steps > li:is(.done, .blocked)::before {
  border: 0;
  background: var(--tone);
  mask: ${CHECK_MASK} center / 10px 10px no-repeat, linear-gradient(#000 0 0);
  mask-composite: exclude;
}
.steps > li.blocked::before { mask-image: ${CROSS_MASK}, linear-gradient(#000 0 0); }
.steps > li.active::before {
  border: 2px solid var(--tone);
  background: radial-gradient(circle, var(--tone) 0 3px, transparent 3.5px);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--tone) 18%, transparent);
}
.step-title { grid-column: 1; font-weight: 500; }
.steps > li.active .step-title { font-weight: 600; }
.steps > li.todo .step-title { color: var(--muted-foreground); }
.step-meta {
  grid-column: 2;
  grid-row: 1;
  font-size: 11px;
  line-height: 20px;
  white-space: nowrap;
  color: var(--muted-foreground);
  font-variant-numeric: tabular-nums;
}
.step-detail { grid-column: 1 / -1; font-size: 12px; color: var(--muted-foreground); }
.steps.horizontal { flex-direction: row; }
.steps.horizontal > li {
  flex: 1 1 0;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  padding: 26px 12px 0 0;
}
.steps.horizontal > li:last-child { padding-right: 0; }
.steps.horizontal > li::before { top: 0; }
.steps.horizontal > li::after { left: 22px; right: 6px; top: 7.5px; bottom: auto; width: auto; height: 1px; }
.steps.horizontal .step-meta { grid-column: 1; grid-row: auto; line-height: 1.55; }
@media (max-width: 480px) {
  .steps.horizontal { flex-direction: column; }
  .steps.horizontal > li { flex: none; grid-template-columns: minmax(0, 1fr) auto; padding: 0 0 16px 28px; }
  .steps.horizontal > li:last-child { padding-bottom: 0; }
  .steps.horizontal > li::before { top: 2px; }
  .steps.horizontal > li::after { left: 7.5px; right: auto; top: 22px; bottom: 4px; width: 1px; height: auto; }
  .steps.horizontal .step-meta { grid-column: 2; grid-row: 1; line-height: 20px; }
}
`;

/**
 * Hand-drawn SVG classes. Each property yields to the element's own
 * presentation attribute (D3 visuals set `.attr("class", "node").attr("fill", …)`),
 * which plain CSS would otherwise override.
 */
const SVG_CLASSES: readonly (readonly [selector: string, declarations: Record<string, string>])[] =
  [
    ["svg .node", { fill: "var(--card)", stroke: "var(--border)", "stroke-width": "1" }],
    ["svg .node-label", { fill: "var(--foreground)", "font-size": "12px", "font-weight": "500" }],
    ["svg .edge", { fill: "none", stroke: "var(--muted-foreground)", "stroke-width": "1.25" }],
    ["svg .edge-label", { fill: "var(--muted-foreground)", "font-size": "11px" }],
    // Later and more specific than the rules above: the accent wins over them.
    ["svg .accent", { stroke: "var(--primary)" }],
    [
      "svg :is(rect, circle, ellipse, polygon, path).accent:not(.edge)",
      { fill: "color-mix(in oklab, var(--primary) 12%, var(--card))" },
    ],
    ["svg text.accent", { fill: "var(--primary)", stroke: "none" }],
  ];

function svgClassRules(): string {
  return SVG_CLASSES.flatMap(([selector, declarations]) =>
    Object.entries(declarations).map(
      ([property, value]) => `${selector}:not([${property}]) { ${property}: ${value}; }`,
    ),
  ).join("\n");
}

const TABS_AND_SVG_CSS = `
.tabs { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.tab-list {
  display: inline-flex;
  align-self: flex-start;
  max-width: 100%;
  gap: 2px;
  padding: 2px;
  overflow-x: auto;
  scrollbar-width: none;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--foreground) 4%, transparent);
}
.tab-list > button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--muted-foreground);
  transition: color 120ms ease, background-color 120ms ease;
}
.tab-list > button:hover { background: transparent; color: var(--foreground); }
.tab-list > button.active {
  color: var(--foreground);
  background: color-mix(in oklab, var(--foreground) 10%, transparent);
}
${svgClassRules()}
`;

export const KIT_BLOCKS_CSS = LAYOUT_CSS + METER_CSS + STEPS_CSS + TABS_AND_SVG_CSS;
