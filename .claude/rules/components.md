---
description: Where React components live and which primitives to reuse
paths:
  - "packages/desktop/src/components/**"
---

shadcn/ui primitives live in `ui/` (new-york style, neutral base): build buttons, dialogs, dropdowns and inputs from them. Feature components go in the matching feature subdirectory (`agent-session/`, `editor/`, …) or, when none fits, directly in `components/`.
