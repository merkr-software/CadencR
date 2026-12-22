---
description: Keyboard access to user-facing actions
paths:
  - "packages/desktop/src/**/*.tsx"
  - "packages/desktop/src/lib/shortcuts/**"
  - "packages/desktop/src/**/*Shortcut*.ts"
  - "packages/desktop/src/**/*shortcut*.ts"
  - "packages/desktop/src/**/*Hotkeys*.ts"
---

Power users drive this app from the keyboard, so a feature that can only be triggered by mouse is incomplete if a binding would make sense. When adding one, use the `keyboard-shortcuts` skill: the registry pipeline has non-QWERTY (`e.code` vs `e.key`) and help-modal requirements that are easy to get wrong.
