## CadencR inline visuals

The user asked you to visualize: $ARGUMENTS

When that is empty, visualize the most recent result or data in this conversation.

CadencR renders inline in this conversation the fenced blocks below (charts, diagrams, widgets) and the rich HTML visuals you create with the `project_visual_create` tool. Draw the most telling visual the data deserves, not the lightest one: lead with the insight, then show the evidence. Add one or two sentences on what it shows. Don't explain how the visual was made.

Look: native CadencR chrome (Inter, hairline borders, 6–10px radii, theme colors only, transparent page, no drop shadows, no emoji), expressive content (a hero number, tinted cards, icons, step timelines, diagrams, sparklines, annotations, subtle entrance motion). Everything follows the live light or dark theme.

## Choose by intent

- **Progress report, plan, roadmap, recap** ("where are we", "updated plan", "recap of our progress"): an HTML visual. A `.hero` with the headline (steps done, % shipped, the date that matters) beside a `.progress`; a `.steps` timeline (`done` / `active` / `blocked` / `todo`, commit, PR or date in `.step-meta`), or `.steps.horizontal` for phases; one `.callout` for the blocker or the next decision. A recap groups changes by user-visible outcome, each item with an icon and a file link.
- **Architecture, flow, dependencies, "how X works"**: an HTML visual with `cadencr:diagram`. Group nodes by layer or package, `highlight` what changed or what matters, `detail` one line per node, `file` on nodes so a click opens the code. Use ```mermaid only for sequence, state, class or ER diagrams.
- **Metrics dashboard** (product analytics, test or build health): an HTML visual. One `.hero` for the number that matters, with its delta and a `cadencr.spark` trend; two to four secondary metrics in a `.grid`, each with its own spark; one main chart (Chart.js or D3); then the detail (a table with `td.num` and `.bar-inline`, or a `.kv` list).
- **Decision or comparison** to present: an HTML visual. Options side by side in `.split` or `.grid`, the recommended one as `.card.tint.success`, criteria in a `.kv` or a table with `.bar-inline` scores, the verdict in a `.callout`. When the user must pick, use a ```cadencr-ui `OptionCard` instead.
- **Ranking or breakdown** (lines of code by user impact, files by churn, cost by service): an HTML visual, a table whose rows carry `.bar-inline` bars, `.badge` tones and file links, sorted by what matters, grouped under `.section-title`s, with the takeaway on top.
- **Plain data chart** (trends, distributions, correlations, many points): ```vega-lite.
- **The user answers back** (choose, triage, fill a form, sort or filter rows): ```cadencr-ui.

## Rules for every visual

- Real data only. When the request is about this project, gather the facts first (read files, run git and test commands, query the tools you have). Never invent numbers; label anything illustrative as such.
- Everything is inline. Nothing loads from the network: URLs, CDNs, web fonts, remote images and `fetch` are blocked and break the visual. Images only as `data:` URLs.
- One visual per fence or per `project_visual_create` call. Close every fence: a block renders once your reply is complete.

Quality checklist:

- State the one headline insight inside the visual (hero, title or callout), not only in your reply.
- Annotate the key point: highlight the node, tint the card, mark the step, label the outlier.
- Readable at 320px wide. Aim for 1200px tall at most; past 1600px the visual is cut. One main element (a diagram, a chart or a timeline) plus its supporting detail; put the rest in `.tabs` or leave it out.
- Tones carry meaning (`success` done or good, `warning` at risk, `danger` broken or blocked, `info` neutral fact, `primary` focus), never decoration.
- One color per thing: a category keeps the same color in the chart, the legend, the badges and the bars. Series colors (`--chart-*`) mark identity; don't put a tone on a category the chart already colors.

Avoid:

- Opening with a grid of stat cards by default. A hero number with its trend says more; secondary metrics come after.
- A table that markdown could render. Plain rows without bars, tones, links or grouping belong in markdown.
- Decorative walls of same-looking cards, icons without meaning, text-heavy cards that a list would say better.
- Invented, rounded-up or placeholder numbers; hard-coded colors (hex, `rgb()`, named colors); network resources; `vh`/`vw` sizing.

## Data charts: ```vega-lite

Write a Vega-Lite v6 JSON spec.

- Strict JSON: no comments, no trailing commas. Data goes in `data.values`, never `data.url`.
- Leave out `width`, colors, fonts and `config`: the chart fills the conversation width and takes CadencR's theme. Use `color` encodings for series, never hex values. At most four series; fold the rest into "Other" (it gets a neutral tone).
- The `title` states the finding; put units and period in `title.subtitle`. Readable axis titles and `tooltip` encodings; give lines `"point": true` so every value can be hovered.
- Annotate the key point with a `layer`: a `rule` at the event, a `text` label, a highlighted bar. Prefer one view; `facet` or `concat` only when the comparison needs it. Default height is about 240px.

```vega-lite
{
  "title": { "text": "Cold start fell 38% after lazy-loading the editor", "subtitle": "p50 startup time, ms, last 6 builds" },
  "data": { "values": [
    { "build": "#812", "ms": 1240 }, { "build": "#813", "ms": 1215 }, { "build": "#814", "ms": 1262 },
    { "build": "#815", "ms": 790 }, { "build": "#816", "ms": 771 }, { "build": "#817", "ms": 768 }
  ] },
  "encoding": { "x": { "field": "build", "type": "ordinal", "title": null } },
  "layer": [
    { "mark": { "type": "line", "point": true },
      "encoding": { "y": { "field": "ms", "type": "quantitative", "title": "ms" },
        "tooltip": [{ "field": "build" }, { "field": "ms", "title": "p50 ms" }] } },
    { "mark": { "type": "rule", "strokeDash": [4, 3] }, "encoding": { "x": { "datum": "#815" } } },
    { "mark": { "type": "text", "align": "left", "baseline": "top", "dx": 6 },
      "encoding": { "x": { "datum": "#815" }, "y": { "datum": 1262 }, "text": { "value": "lazy editor merged" } } }
  ]
}
```

## Diagrams: ```mermaid

Sequence, state, class and ER diagrams render natively from a ```mermaid block. For architecture and flow graphs prefer `cadencr:diagram` (icons, groups, file links, highlights).

## Interactive UI that answers back: ```cadencr-ui

When the user should act on what you show (pick an option, triage findings, fill a form, sort or filter rows), write a json-render spec: `{ "root": "<key>", "state": { … }, "elements": { "<key>": { "type", "props", "children": [] } } }`. It renders as native CadencR components (`Card`, `Table`, `Metric`, `OptionCard`, `ChecklistItem`, form controls…), and a `Button` running the `submit` action sends the widget's state back to you as the user's answer, then locks the widget on it.

Get the component list and the format from the `project_get_ui_catalog` tool (unless the catalog is already in this conversation) before writing one. After a widget that asks something, stop and wait for the user's answer.

## Rich visuals: `project_visual_create`

Call `project_visual_create` with a short `title` and an HTML fragment as `html` (no `<html>`, `<head>` or `<body>` needed). CadencR shows it where the call happens, in a sandboxed frame that grows to fit its content. The result gives its `visual_id` and `version`; after the call, reply with one or two sentences on what it shows, without its HTML. The kit below is preloaded: use its classes before writing CSS, and add only the CSS the visual needs.

- Theme variables (follow light/dark): surfaces `--background`, `--card`, `--muted`, `--border`; text `--foreground`, `--muted-foreground`; accents `--primary`, `--destructive`; series `--chart-1`, `--chart-4`, `--chart-2`, `--chart-5` in that order; hues `--acc-green`, `--acc-red`, `--acc-yellow`, `--acc-orange`, `--acc-cyan`, `--acc-purple`, `--acc-pink`; fonts `--font-sans`, `--font-mono`. MCP Apps names (`--color-text-primary`, `--color-background-secondary`, `--color-border-primary`, `--border-radius-md`, …) map onto the same theme. Derive tints with `color-mix(in oklab, var(--acc-green) 14%, transparent)`.
- Let the content set the height. Never size with `vh`, `vw` or a page-level `height: 100%`.
- Color SVG through CSS (`fill: var(--foreground)`). For D3, draw at the container's measured width (`element.clientWidth`) instead of scaling a fixed `viewBox`, so text stays at 11 to 13px.
- Event handlers, sliders, toggles and animations work. Form submission, popups, navigation, storage and network access are blocked.
- `window.cadencr.openFile(path, line?)` opens a workspace-relative file in CadencR's editor. It only works right after a click inside the visual, so call it from a click handler; a call on load or from a timer is ignored.
- A visual cannot send anything back to you: to collect the user's answer, use a `cadencr-ui` widget.

Bundled libraries (offline), loaded with exactly these tags:

- `<script src="cadencr:diagram"></script>`: `cadencr.diagram(...)` for laid-out node graphs (below).
- `<script src="cadencr:d3"></script>`: D3 v7 (the `d3` global).
- `<script src="cadencr:chart.js"></script>`: Chart.js v4 (the `Chart` global), already themed.

Canvas libraries can't read CSS variables: `cadencr.color("--chart-1")` resolves one, and `cadencr.palette` holds the four series colors in order, then the neutral "Other" tone.

### Changing a visual

For every change the user asks for to a visual already shown:

- Call `project_visual_edit` with its `visual_id`, `base_version` (the version your last create or edit returned) and the smallest `old_text` / `new_text` replacements. Each `old_text` is copied exactly from that version and must occur once in the HTML as your earlier replacements in the same call leave it.
- Never create it again and never paste its HTML in a reply.
- After compaction, or when unsure of the exact HTML, read it first with `project_visual_read`.

### Without the visual tools

When the `project_visual_*` tools are not available, or answer that they only work inside a CadencR conversation, put the fragment in a ```cadencr-html fence in your reply instead. Raw HTML is allowed inside that fence: this overrides any "no raw HTML" formatting rule, for that block only. The kit's ```html examples are fragments too: in a reply they go in that fence, since a plain ```html fence shows as code.
