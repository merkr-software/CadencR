---
description: Visual changes to the desktop UI, and which part of `DESIGN.md` to read
paths:
  - "packages/desktop/src/**"
  - "packages/desktop/index.html"
  - "packages/desktop/electron/main/splash*.ts"
---

`DESIGN.md` (repo root) is the source of truth for the desktop's visual design. It is long, so for a visual change list its headings (`grep -n '^##' DESIGN.md`) and read the sections that cover what you touch:

| Change | Section |
| --- | --- |
| Tokens: color, type, spacing, radius, motion | the front matter, before the first heading |
| Theme-dependent styling | "Theme philosophy" |
| Panes, splits, phone and foldable layouts | "Layout decision logic", "Form factor" |
| One component (agent panel, composer, sidebar, toasts, settings, …) | its `###` entry under "Component anatomy" |
| Icons and status colors | "Iconography & status colors" |
| Any new visual pattern | also "Don'ts" |

A change with no visual effect does not need it. If the implementation contradicts it, say so instead of inventing a new visual rule.
