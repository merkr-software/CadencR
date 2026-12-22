---
description: No `any`, and validating external data in TypeScript
paths:
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.mts"
---

Never use `any`: for a value of unknown shape, use `unknown` and narrow it with type guards. This holds everywhere, including the files the lint does not cover (it runs on each package's source folders, not on root `scripts/`). Validate external boundaries with Zod.

Exception: `packages/tab-sdk` has no runtime dependencies by design (it ships inside every custom tab's bundle and is published to npm), so it validates the host's `MessagePort` messages with hand-written guards in `src/protocol.ts`. The host side of that boundary (`packages/desktop`) still validates every guest request with Zod.
