---
description: Where Rust unit and integration tests go
paths:
  - "**/*.rs"
---

Keep Rust unit tests inline, behind `#[cfg(test)]` in the file they cover. If a module needs more room, split the production code into smaller modules and keep each one's tests with it. The existing sibling `*_tests.rs` files are not a pattern to copy. Integration tests live in the crate's own `tests/` directory, such as `packages/service/tests/`.
