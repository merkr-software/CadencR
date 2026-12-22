---
description: SQLite migrations and database startup
paths:
  - "packages/service/src/shared/db.rs"
  - "packages/service/src/shared/migrate/**"
  - "packages/service/src/startup/database.rs"
  - "packages/service/migrations/**"
---

Migrations live in `packages/service/migrations/`, named `YYYYMMDDHHMMSS_description.sql`. They are plain, non-reversible `.sql` files (no `.up`/`.down`), embedded via `sqlx::migrate!()` and run on server startup. A released migration has already run on users' machines, so it is never edited, only followed by another one.

Use the `migration-safety` skill to write or change a migration, above all for destructive changes, schema rebuilds, foreign-key edits or data cleanup.
