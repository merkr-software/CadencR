---
description: Rust builders and constructors use `bon`
paths:
  - "**/*.rs"
---

Rust construction APIs use [`bon`](https://bon-rs.com/) (`#[derive(bon::Builder)]`, `#[bon::builder]` or `#[bon::bon]`) instead of handwritten builders.

- Use a builder when positional arguments would be ambiguous: several same-typed, optional or defaulted values. Keep a plain constructor for one or two unambiguous inputs.
- When you substantially change a handwritten builder or a long positional constructor, migrate it to `bon` in the same change, and leave unrelated ones alone.
- A migration keeps existing defaults, invariants, visibility and conversions, and tests the generated construction API.
- Keep `bon.workspace = true` in the manifest of every workspace package; the version is set in the root `Cargo.toml`. `packages/app-paths-rs`, which builds nothing, is the one exception.
