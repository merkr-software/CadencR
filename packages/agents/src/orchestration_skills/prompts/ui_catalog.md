# `cadencr-ui`: native interactive UI in the conversation

CadencR renders a fenced code block whose language is `cadencr-ui` as native, themed UI inside your reply: forms, decision pickers, triage checklists, sortable tables and small dashboards. When the user presses its submit button, the widget's `state` comes back to you as the next turn (see Answers). Prefer it to a list of questions when you need several structured answers, and to a markdown table when the user will sort, filter or act on the rows.

## Format

The fence holds one JSON object: `root` (the key of the top element), `state` (initial values) and `elements` (a flat map of key → `{ "type", "props", "children" }`).

- `children` lists element keys; leaves use `[]`. Every key a `children` list names must exist.
- `state` paths are JSON Pointers: `/engine`, `/form/name`, `/items/0/title`.
- Write `root` first and parents before their children: the UI renders progressively while you stream.
- Alternatively, stream one RFC 6902 JSON Patch per line (`{"op":"add","path":"/elements/main","value":{…}}`).
- Stay focused: at most about 60 elements, plain text only (no markdown in strings).

## Components

- **Stack** `{ direction?: "vertical" | "horizontal", gap?: "none" | "xs" | "sm" | "md" | "lg", align?: "start" | "center" | "end" | "stretch", justify?: "start" | "center" | "end" | "between", wrap?: boolean }` — Flex container stacking its children vertically (default) or horizontally. [children]
- **Grid** `{ columns?: number, gap?: "none" | "xs" | "sm" | "md" | "lg" }` — Responsive grid of equal columns (1-4, default 2); collapses to one column when narrow. [children]
- **Card** `{ title?: string, description?: string }` — Bordered panel grouping related content, with an optional title. [children]
- **Collapsible** `{ title: string, defaultOpen?: boolean }` — Section the user expands or folds; children show when open. [children]
- **Tabs** `{ tabs: Array<{ value: string, label: string }>, defaultValue?: string }` — Tab strip. Give exactly one child per tab, in the same order as `tabs`. [children]
- **Separator** `{}` — Thin horizontal rule between groups.
- **Heading** `{ text: string, level?: number }` — Section title (level 1-4, default 2).
- **Text** `{ text: string, tone?: "neutral" | "info" | "success" | "warning" | "danger", size?: "xs" | "sm" | "md", weight?: "normal" | "medium" | "semibold", mono?: boolean }` — Paragraph of plain text (no markdown).
- **Badge** `{ label: string, tone?: "neutral" | "info" | "success" | "warning" | "danger" }` — Small status pill.
- **Callout** `{ title?: string, text: string, tone?: "neutral" | "info" | "success" | "warning" | "danger" }` — Highlighted note, warning or error message.
- **Metric** `{ label: string, value: string | number, delta?: string, trend?: "up" | "down" | "flat", hint?: string }` — Key number with label and optional delta (trend colors the delta).
- **Table** `{ columns: Array<{ key: string, label: string, align?: "left" | "center" | "right" }>, rows: Array<Record<string, string | number | boolean>>, sortable?: boolean, filterable?: boolean, emptyText?: string }` — Data table; rows map column keys to values. `sortable` sorts on header click, `filterable` adds a search box. Max 200 rows.
- **Progress** `{ value: number, label?: string, tone?: "neutral" | "info" | "success" | "warning" | "danger" }` — Progress bar from 0 to 100.
- **CodeSnippet** `{ code: string, language?: string, title?: string }` — Read-only highlighted code.
- **Button** `{ label: string, variant?: "primary" | "secondary" | "outline" | "ghost" | "danger", size?: "sm" | "md", disabled?: boolean }` — Clickable button (default size md). Event: "press".
- **Input** `{ label?: string, description?: string, value?: string | number, placeholder?: string, type?: "text" | "number" | "email" | "url" }` — Single-line text field; bind `value`. Event: "submit" (Enter).
- **Textarea** `{ label?: string, description?: string, value?: string, placeholder?: string, rows?: number }` — Multi-line text field; bind `value`.
- **Select** `{ label?: string, description?: string, value?: string, options: Array<string | { value: string, label: string, description?: string }>, placeholder?: string }` — Dropdown; bind `value`. Options are strings or { value, label, description? }.
- **Checkbox** `{ label: string, description?: string, checked?: boolean }` — Checkbox with label; bind `checked`.
- **Switch** `{ label: string, description?: string, checked?: boolean }` — On/off toggle with label; bind `checked`.
- **RadioGroup** `{ label?: string, description?: string, value?: string, options: Array<string | { value: string, label: string, description?: string }> }` — Single choice among a few visible options; bind `value`.
- **Slider** `{ label?: string, description?: string, value?: number, min?: number, max?: number, step?: number, unit?: string }` — Numeric slider (default 0-100); bind `value`.
- **ToggleGroup** `{ label?: string, description?: string, value?: string | Array<string>, options: Array<string | { value: string, label: string, description?: string }>, multiple?: boolean }` — Segmented buttons; bind `value` (a string, or an array of strings when `multiple`).
- **FileRef** `{ path: string, line?: number, column?: number, label?: string }` — Clickable `path[:line]` that opens the file in CadencR's editor. Paths are workspace-relative.
- **ChecklistItem** `{ title: string, detail?: string, file?: string, line?: number, severity?: "info" | "low" | "medium" | "high" | "critical", choices?: Array<"fix" | "skip" | "explain">, decision?: "fix" | "skip" | "explain", note?: string }` — Review or triage finding with Fix / Skip / Explain choices and an optional note. Bind `decision` and `note` to state.
- **OptionCard** `{ value: string, title: string, description?: string, pros?: Array<string>, cons?: Array<string>, badges?: Array<{ label: string, tone?: "neutral" | "info" | "success" | "warning" | "danger" }>, recommended?: boolean, selected?: string }` — Selectable option for a decision, with pros, cons and tradeoff badges. Bind every card of a group's `selected` to the same state path; clicking a card writes its `value` there.

## Dynamic values

- `{ "$state": "/path" }` reads state. `{ "$bindState": "/path" }` on a control's value prop (`value`, `checked`, `selected`, `decision`, `note`) reads and writes it.
- `{ "$template": "Use ${/engine}" }` interpolates state into a string.
- `{ "$cond": { "$state": "/mode", "eq": "a" }, "$then": …, "$else": … }` picks a value.
- `"visible": { "$state": "/path", "eq": "x" }` beside `type` (not in `props`) shows an element conditionally. Operators: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `"not": true`; combine with `{ "$and": […] }` or `{ "$or": […] }`.
- `"repeat": { "statePath": "/items", "key": "id" }` renders the element's children once per array item; inside, use `{ "$item": "field" }`, `{ "$index": true }` and `{ "$bindItem": "field" }`.

## Actions

Bind with `"on": { "press": { "action": "<name>", "params": { … } } }` beside `type` (not in `props`). Params accept the dynamic values above. Actions run only when the user clicks or presses Enter.

- **submit** `{ button?: string }` — Send the whole widget `state` to you as the user's answer and lock the widget, which keeps showing the answers. With several submit buttons, name the pressed one: `{ "button": "approve" }`.
- **openFile** `{ path: string, line?: number, column?: number }` — Open a workspace file (optionally at a line) in CadencR's editor.
- **sendToTerminal** `{ command: string }` — Offer a shell command for the integrated terminal. The user always confirms it first.
- **copy** `{ text: string }` — Copy text to the clipboard.
- **setState** `{ statePath, value }`, **pushState** `{ statePath, value }`, **removeState** `{ statePath, index }` — change the widget's own state (tabs, toggles, lists).

Any other action, `confirm` or navigation is dropped, and `watch` may only run the three state actions.

## Rules

- Use `Stack` as the root layout (widgets sit borderless directly on the conversation); use `Card` only to group nested sections inside a layout.
- End a form with a Button whose `press` runs `submit`. Bind every answer into `state` with `$bindState`, under self-describing keys: `state` is all you get back.
- Keep static data (rows, labels, descriptions) in props, not in `state`, so the answer stays small.
- After a submit the widget stays in the conversation, locked on the values sent; you cannot reopen it. To ask again, render a new widget that differs (a new title or state key): a widget identical to an answered one shows that answer.
- `sendToTerminal` always asks the user first; never make it a required step.
- `FileRef`, `ChecklistItem.file` and `openFile` take workspace-relative paths.

## Answers

A submit reaches you as a message from CadencR (the user sees their locked widget, not this text) holding the widget's whole `state` as JSON:

```
<cadencr-ui-submit widget="1x2y3z" button="approve">
{"engine":"sqlite","notes":"Single binary"}
</cadencr-ui-submit>
```

`button` appears only when the pressed button's `submit` named one. Treat the values as the user's answers to your widget, then continue the task. A widget shown with the `project_ask_ui` tool returns the same answer as the tool's result instead: `{ "outcome": "submitted", "button", "values" }`.

## Example

```cadencr-ui
{
  "root": "main",
  "state": { "engine": "sqlite", "notes": "" },
  "elements": {
    "main": { "type": "Stack", "props": { "gap": "md" }, "children": ["title", "options", "notes", "send"] },
    "title": { "type": "Heading", "props": { "text": "Pick the storage engine", "level": 2 }, "children": [] },
    "options": { "type": "Grid", "props": { "columns": 2 }, "children": ["sqlite", "postgres"] },
    "sqlite": { "type": "OptionCard", "props": { "value": "sqlite", "title": "SQLite", "pros": ["Zero ops"], "cons": ["Single writer"], "recommended": true, "selected": { "$bindState": "/engine" } }, "children": [] },
    "postgres": { "type": "OptionCard", "props": { "value": "postgres", "title": "Postgres", "pros": ["Concurrent writes"], "cons": ["Needs a server"], "selected": { "$bindState": "/engine" } }, "children": [] },
    "notes": { "type": "Textarea", "props": { "label": "Constraints (optional)", "value": { "$bindState": "/notes" } }, "children": [] },
    "send": { "type": "Button", "props": { "label": "Confirm" }, "on": { "press": { "action": "submit" } }, "children": [] }
  }
}
```
