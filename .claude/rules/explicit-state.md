---
description: Loading state for async operations in the UI
paths:
  - "packages/desktop/src/**"
  - "packages/desktop/index.html"
  - "packages/desktop/electron/main/splash*.ts"
  - "packages/desktop/electron/main/startup-splash.ts"
---

Every async operation the user starts or waits on shows a loading state: a loader, skeleton or progress indicator. An unacknowledged wait reads as a frozen app. Only background work that nobody asked for or waits on can stay silent.
