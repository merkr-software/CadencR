/**
 * The diagram's stylesheet, added once to the visual's document. Everything is
 * painted from the theme variables the visual document publishes, so a
 * diagram follows the live theme like the rest of the kit: flat cards with
 * hairline borders, tones as tints of the theme's hues, no shadows.
 */
export const DIAGRAM_STYLE_ID = "cadencr-diagram-style";

export const DIAGRAM_CSS = `
.cd-scroll { overflow-x: auto; overflow-y: hidden; overscroll-behavior-x: contain; }
/* More cards past an edge: that edge fades out. A mask, so it needs no theme color. */
.cd-scroll.fade-right {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 48px), transparent);
}
.cd-scroll.fade-left {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 48px);
  mask-image: linear-gradient(to right, transparent, #000 48px);
}
.cd-scroll.fade-left.fade-right {
  -webkit-mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent);
  mask-image: linear-gradient(to right, transparent, #000 48px, #000 calc(100% - 48px), transparent);
}
.cd-diagram { display: block; max-width: none; margin: 0 auto; overflow: visible; font-family: var(--font-sans); }
.cd-diagram text { font-family: inherit; }
.cd-group-box {
  fill: color-mix(in oklab, var(--foreground) 2.5%, transparent);
  stroke: color-mix(in oklab, var(--muted-foreground) 45%, transparent);
  stroke-width: 1;
  stroke-dasharray: 3 4;
}
.cd-group.has-tone .cd-group-box {
  fill: color-mix(in oklab, var(--cd-tone) 5%, transparent);
  stroke: color-mix(in oklab, var(--cd-tone) 55%, transparent);
}
.cd-group-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  fill: var(--muted-foreground);
}
.cd-group.has-tone .cd-group-label { fill: color-mix(in oklab, var(--cd-tone) 75%, var(--foreground)); }
.cd-edge-path {
  fill: none;
  stroke: color-mix(in oklab, var(--muted-foreground) 65%, transparent);
  stroke-width: 1.4;
  stroke-linecap: round;
}
.cd-edge-arrow { fill: color-mix(in oklab, var(--muted-foreground) 80%, transparent); }
.cd-edge.is-dashed .cd-edge-path { stroke-dasharray: 4 4; }
.cd-edge.has-tone .cd-edge-path { stroke: color-mix(in oklab, var(--cd-tone) 80%, transparent); }
.cd-edge.has-tone .cd-edge-arrow { fill: var(--cd-tone); }
.cd-edge-chip { fill: var(--background); stroke: var(--border); stroke-width: 1; }
.cd-edge-text { font-size: 11px; font-weight: 500; fill: var(--muted-foreground); }
.cd-edge.has-tone .cd-edge-text { fill: color-mix(in oklab, var(--cd-tone) 80%, var(--foreground)); }
.cd-card { fill: var(--card); stroke: var(--border); stroke-width: 1; }
.cd-node.has-tone .cd-card {
  fill: color-mix(in oklab, var(--cd-tone) 9%, var(--card));
  stroke: color-mix(in oklab, var(--cd-tone) 45%, var(--border));
}
.cd-icon-chip { fill: color-mix(in oklab, var(--foreground) 7%, transparent); }
.cd-node.has-tone .cd-icon-chip { fill: color-mix(in oklab, var(--cd-tone) 18%, transparent); }
.cd-icon { color: var(--muted-foreground); overflow: visible; }
.cd-node.has-tone .cd-icon { color: var(--cd-tone); }
.cd-label { font-size: 13px; font-weight: 600; fill: var(--foreground); }
.cd-detail { font-size: 11px; fill: var(--muted-foreground); }
.cd-detail.is-file { font-family: var(--font-mono); }
.cd-ring { fill: none; stroke: color-mix(in oklab, var(--primary) 30%, transparent); stroke-width: 3; }
.cd-node.is-highlight .cd-card { stroke: var(--primary); stroke-width: 1.5; }
.cd-file-mark { fill: none; stroke: var(--muted-foreground); stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; opacity: 0.6; }
.cd-node.is-file { cursor: pointer; }
.cd-node:focus { outline: none; }
.cd-node.is-file:hover .cd-card { stroke: var(--primary); }
.cd-node.is-file:hover .cd-file-mark { stroke: var(--primary); opacity: 1; }
.cd-node:focus-visible .cd-card { stroke: var(--ring); stroke-width: 2; }
.cd-node, .cd-edge, .cd-group { transition: opacity 120ms ease; }
.cd-edge-path, .cd-edge-arrow { transition: stroke 120ms ease, fill 120ms ease; }
.cd-diagram.is-focused .cd-node:not(.is-near) { opacity: 0.38; }
.cd-diagram.is-focused .cd-edge:not(.is-near) { opacity: 0.15; }
.cd-diagram.is-focused .cd-edge.is-near:not(.has-tone) .cd-edge-path { stroke: var(--foreground); }
.cd-diagram.is-focused .cd-edge.is-near:not(.has-tone) .cd-edge-arrow { fill: var(--foreground); }
.cd-diagram.is-focused .cd-edge.is-near .cd-edge-path { stroke-width: 1.8; }
@keyframes cd-in { from { opacity: 0; } }
@media (prefers-reduced-motion: no-preference) {
  .cd-diagram.is-entering .cd-node,
  .cd-diagram.is-entering .cd-edge,
  .cd-diagram.is-entering .cd-group {
    animation: cd-in 320ms ease-out both;
    animation-delay: calc(var(--cd-delay, 0) * 1ms);
  }
}
@media (prefers-reduced-motion: reduce) {
  .cd-node, .cd-edge, .cd-group, .cd-edge-path, .cd-edge-arrow { transition: none; }
}
/* The app's Animations setting is off, or the visual already played once. */
html[data-animations="off"] .cd-diagram :is(.cd-node, .cd-edge, .cd-group, .cd-edge-path, .cd-edge-arrow) {
  animation: none;
  transition: none;
}
`;
