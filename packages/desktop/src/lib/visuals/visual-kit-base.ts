/**
 * The kit's foundation: the MCP Apps standard variable names mapped onto the
 * theme tokens, then Cadencr's element defaults (DESIGN.md: Inter 13px body,
 * hairline borders, 6–10px radii, flat surfaces) and the original classes.
 */
export const KIT_BASE_CSS = `
:root {
  --color-background-primary: var(--background);
  --color-background-secondary: var(--card);
  --color-background-tertiary: var(--muted);
  --color-background-inverse: var(--foreground);
  --color-background-ghost: transparent;
  --color-background-info: color-mix(in oklab, var(--acc-cyan) 14%, transparent);
  --color-background-danger: color-mix(in oklab, var(--destructive) 14%, transparent);
  --color-background-success: color-mix(in oklab, var(--acc-green) 14%, transparent);
  --color-background-warning: color-mix(in oklab, var(--acc-yellow) 14%, transparent);
  --color-text-primary: var(--foreground);
  --color-text-secondary: var(--muted-foreground);
  --color-text-tertiary: color-mix(in oklab, var(--muted-foreground) 70%, transparent);
  --color-text-inverse: var(--background);
  --color-text-info: var(--acc-cyan);
  --color-text-danger: var(--destructive);
  --color-text-success: var(--acc-green);
  --color-text-warning: var(--acc-yellow);
  --color-border-primary: var(--border);
  --color-border-secondary: color-mix(in oklab, var(--border) 60%, transparent);
  --color-border-tertiary: color-mix(in oklab, var(--border) 35%, transparent);
  --color-border-info: color-mix(in oklab, var(--acc-cyan) 40%, transparent);
  --color-border-danger: color-mix(in oklab, var(--destructive) 40%, transparent);
  --color-border-success: color-mix(in oklab, var(--acc-green) 40%, transparent);
  --color-border-warning: color-mix(in oklab, var(--acc-yellow) 40%, transparent);
  --color-ring-primary: var(--ring);
  --font-weight-normal: 400;
  --font-weight-medium: 500;
  --font-weight-semibold: 600;
  --font-weight-bold: 700;
  --font-text-xs-size: 11px;
  --font-text-sm-size: 12px;
  --font-text-md-size: 13px;
  --font-text-lg-size: 14px;
  --font-heading-sm-size: 14px;
  --font-heading-md-size: 17px;
  --font-heading-lg-size: 22px;
  --border-radius-xs: 4px;
  --border-radius-sm: 6px;
  --border-radius-md: 8px;
  --border-radius-lg: 10px;
  --border-radius-xl: 12px;
  --border-radius-full: 9999px;
  --border-width-regular: 1px;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html { height: auto; }
html, body { margin: 0; padding: 0; background: transparent; }
body {
  display: flow-root;
  padding: 2px;
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.55;
  color: var(--foreground);
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3 { margin: 0 0 8px; line-height: 1.25; color: var(--foreground); }
h1 { font-size: 17px; font-weight: 700; }
h2 { font-size: 14px; font-weight: 600; }
h3 { font-size: 13px; font-weight: 600; }
p { margin: 0 0 8px; }
/* The visual's closing heading or paragraph keeps no margin (scripts and styles
   after it draw nothing): the reply around the visual sets its spacing. Nested
   ones keep theirs, as a subtitle over a chart. */
body > :is(h1, h2, h3, p):not(:has(~ :not(script, style, template))) { margin-bottom: 0; }
a { color: var(--primary); }
code, pre, .mono { font-family: var(--font-mono); font-size: 12px; }
svg { max-width: 100%; }
.muted { color: var(--muted-foreground); }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px 14px;
}
.card > :last-child { margin-bottom: 0; }
.grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.stat { display: flex; flex-direction: column; gap: 2px; }
.stat-label { font-size: 11px; font-weight: 500; color: var(--muted-foreground); }
.stat-value { font-size: 22px; font-weight: 600; line-height: 1.2; font-variant-numeric: tabular-nums; }
.stat-delta { font-size: 11px; color: var(--muted-foreground); font-variant-numeric: tabular-nums; }
.stat-delta.good { color: var(--acc-green); }
.stat-delta.bad { color: var(--acc-red); }
.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 9999px;
  border: 1px solid var(--border);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.45;
  white-space: nowrap;
  color: var(--foreground);
  background: color-mix(in oklab, var(--foreground) 6%, transparent);
}
.badge:is(.success, .warning, .danger, .info, .primary) {
  color: var(--tone);
  border-color: color-mix(in oklab, var(--tone) 40%, transparent);
  background: color-mix(in oklab, var(--tone) 13%, transparent);
}
button, input, select, textarea { font: inherit; color: inherit; }
button {
  height: 28px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: color-mix(in oklab, var(--foreground) 4%, transparent);
  cursor: pointer;
}
button:hover { background: color-mix(in oklab, var(--foreground) 8%, transparent); }
input[type="text"], input[type="number"], input:not([type]), select, textarea {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--input, var(--border));
  background: var(--background);
}
input[type="range"] { accent-color: var(--primary); }
:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
table { border-collapse: collapse; font-size: 12px; width: 100%; }
th, td {
  border: 0;
  border-bottom: 1px solid color-mix(in oklab, var(--border) 70%, transparent);
  padding: 7px 10px;
  text-align: left;
  vertical-align: middle;
}
th {
  font-size: 11px;
  font-weight: 500;
  color: var(--muted-foreground);
  border-bottom-color: var(--border);
}
:is(th, td):first-child { padding-left: 0; }
:is(th, td):last-child { padding-right: 0; }
tbody tr:last-child > :is(td, th) { border-bottom: 0; }
:is(th, td).num { text-align: right; font-variant-numeric: tabular-nums; }
/* A phone-width visual scrolls a wide table sideways instead of clipping it. */
@media (max-width: 480px) {
  table { display: block; max-width: 100%; overflow-x: auto; }
  th, td { padding: 6px 8px; }
}
`;
