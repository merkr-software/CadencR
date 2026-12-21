## Kit reference (preloaded in every HTML visual)

Tones, one vocabulary everywhere: `success`, `warning`, `danger`, `info`, `primary`, `muted`. Step states: `done`, `active`, `blocked`, `todo`.

Layout and text:

- `.stack` vertical flex (gap 12px); `.row` horizontal wrapping flex; `.grid` responsive card grid; `.split` two columns from 560px wide, one below.
- `.section-title` small uppercase muted label over a section; themed `h1`–`h3`, `.muted`, `.mono`.
- `.card` bordered surface; `.card.tint.<tone>` tinted surface and border (default `primary`).
- `.hero` with `.hero-label`, `.hero-value` (34px, tabular numbers; a tone colors it), `.hero-note` (muted).
- `.stat` with `.stat-label`, `.stat-value`, `.stat-delta` (+ `good` / `bad` by meaning, not direction): compact secondary metric.
- `.callout.<tone>` (default `info`): tinted note, an optional leading `<i data-icon>`, then one element with the text.
- `.badge` (+ tone): small pill. `.status-dot` (+ tone or state): 8px dot.
- `dl.kv`: two-column key/value grid (`dt` muted, `dd` value).
- `.legend` of `<span class="swatch" style="--c: var(--chart-1)">Label</span>` items.

Progress and timelines:

- `<div class="progress success" style="--value: 62%"></div>`: track with a filled bar (tone optional). `<span class="bar-inline" style="--value: 40%"></span>`: thin inline bar for table cells (+ tone).
- `ol.steps` / `ul.steps`, each `li` with a state class and `.step-title`, optional `.step-detail` and `.step-meta` (right-aligned muted text: date, PR, owner). `.steps.horizontal`: phases in a row, stacking when narrow.

Tables: light by default (horizontal hairlines, muted header). `th.num` / `td.num` right-align tabular numbers.

Tabs, wired for you (no script):

```html
<div class="tabs">
  <div class="tab-list"><button data-tab="api" class="active">API</button><button data-tab="ui">UI</button></div>
  <div data-panel="api">…</div>
  <div data-panel="ui" hidden>…</div>
</div>
```

Hand-drawn SVG: `.node` (card-like rect), `.node-label`, `.edge` (muted stroke, no fill), `.edge-label`, `.accent` (primary stroke and fill). A `fill`, `stroke` or `stroke-width` attribute you set on an element keeps priority over these classes.

Motion (short, played on the first render only, off under reduced motion or when CadencR's animations are off): `.reveal` fades an element in; children of `.reveal-stagger` follow in sequence; `.progress` and `.bar-inline` grow from 0; `[data-count]` on an element whose text is the final formatted value (`+76.1k`, `1 284`, `96.4 %`) counts its first number up, keeping your formatting (elements present when the page loads).

Icons: `<i data-icon="git-branch"></i>`, sized by `font-size`, colored by `color`. Only names written literally as `data-icon="name"`, `cadencr.icon("name")` or a diagram node's `icon: "name"` get embedded. `cadencr.icon("name")` returns a fresh `<svg>` element (or `null`) for scripts and D3. Prefer the names below; other Lucide names draw too, but a `data-icon` that Lucide does not have shows the user a visual error. Names:
git-branch git-commit-horizontal git-merge git-pull-request git-compare git-fork tag code braces terminal bug test-tube flask-conical package puzzle blocks file file-text file-code file-plus file-minus file-diff file-check files folder folder-open folder-tree check check-check circle-check circle-x circle-alert circle-dot circle-dashed circle x triangle-alert info ban loader-circle flag bell flame zap shield shield-check clock hourglass timer history calendar milestone user users bot arrow-right arrow-left arrow-up arrow-down arrow-up-right arrow-down-right arrow-right-left chevron-right chevron-down trending-up trending-down repeat refresh-cw rotate-ccw split merge workflow route server database cloud cpu hard-drive memory-stick network globe lock lock-open key-round container box layers plug webhook monitor smartphone chart-column chart-line chart-pie activity gauge percent target trophy dollar-sign search filter settings sliders-horizontal wrench hammer rocket sparkles lightbulb eye link external-link list list-checks list-todo kanban layout-dashboard message-square book-open star trash-2 pencil plus minus copy download upload play pause

Sparklines: `cadencr.spark(target, values, options?)` draws a trend across the width of `target` (an element or a CSS selector), last point marked; `options.kind` `"line"` (default), `"area"` or `"bar"`; `options.tone` a tone or a variable (`"--chart-2"`); `options.height` in px (28). Redraws on resize. Example: `<div id="dau"></div>` then `cadencr.spark("#dau", [412, 430, 455, 448, 502], { kind: "area", tone: "success" })`.

Diagrams: after `<script src="cadencr:diagram"></script>`, `cadencr.diagram(container, spec)` (container: an element or a CSS selector) lays out and draws a themed graph at the container's width, falling back from left-to-right to top-to-bottom when too wide; hovering a node brings out its edges. `spec`:

- `direction`: `"LR"` (default) or `"TB"`.
- `nodes`: `{ id, label, detail?, icon?, tone?, group?, file?, line?, highlight? }`. Label up to 2 lines, detail up to 3 (then cut). `file` (+ `line`) opens the code on click and shows the file name when there is no `detail`; `highlight` rings the node in the primary color; `icon` takes a name from the list above.
- `edges`: `{ from, to, label?, dashed?, tone? }`. `groups`: `{ id, label, tone? }`, drawn as labeled dashed regions.
- `tone`: a kit tone or a theme variable (`"--chart-2"`). An edge to an unknown node id throws an error naming it.

Keep it to the 5–15 nodes that explain the point (hard limit: 80 nodes, 150 edges); label edges with what flows (calls, events, data).

### Example: progress report (`html`)

```html
<div class="stack reveal-stagger">
  <div class="split">
    <div class="hero">
      <div class="hero-label">Remote pairing · steps shipped</div>
      <div class="hero-value" data-count>7 of 11</div>
      <div class="hero-note">On track for Friday if the relay certificate lands by Wednesday</div>
    </div>
    <div class="stack">
      <div class="progress primary" style="--value: 64%"></div>
      <dl class="kv"><dt>Tests</dt><dd>148 passing, 0 failing</dd><dt>Diff</dt><dd class="mono">+2 140 / −380</dd></dl>
    </div>
  </div>
  <div class="section-title">Plan</div>
  <ol class="steps">
    <li class="done"><div class="step-title">Pairing protocol</div><div class="step-detail">QR code plus one-time code, replay-safe</div><div class="step-meta">PR #412</div></li>
    <li class="active"><div class="step-title">Pairing sheet</div><div class="step-detail">Happy path done; expired-code and offline states left</div><div class="step-meta">today</div></li>
    <li class="blocked"><div class="step-title">Relay over TLS</div><div class="step-detail">Waiting for the relay certificate</div></li>
    <li class="todo"><div class="step-title">Mobile reconnect</div></li>
  </ol>
  <div class="callout warning"><i data-icon="triangle-alert"></i><div><b>Blocker:</b> the relay certificate; without it, pairing works on the local network only.</div></div>
  <div class="row muted"><i data-icon="file-code"></i><a href="#" onclick="cadencr.openFile('src/pairing/protocol.ts', 42); return false">src/pairing/protocol.ts</a></div>
</div>
```

### Example: architecture (`html`)

```html
<div id="flow"></div>
<script src="cadencr:diagram"></script>
<script>
cadencr.diagram(document.getElementById("flow"), {
  groups: [{ id: "app", label: "Desktop" }, { id: "svc", label: "Service" }],
  nodes: [
    { id: "ui", label: "Pairing sheet", detail: "QR + code entry", icon: "monitor", group: "app" },
    { id: "api", label: "POST /pair", detail: "verifies the one-time code", icon: "server", group: "svc", file: "src/pairing/routes.rs" },
    { id: "store", label: "Device store", detail: "SQLite, hashed tokens", icon: "database", group: "svc" },
    { id: "relay", label: "Relay", detail: "TLS tunnel, blocked", icon: "globe", tone: "danger", highlight: true }
  ],
  edges: [
    { from: "ui", to: "api", label: "code" },
    { from: "api", to: "store", label: "device token" },
    { from: "api", to: "relay", label: "register", dashed: true, tone: "danger" }
  ]
});
</script>
```
