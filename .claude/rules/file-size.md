---
description: File and function length limits
paths:
  - "**/*.rs"
  - "**/*.ts"
  - "**/*.tsx"
  - "**/*.mts"
  - "**/*.mjs"
  - "**/*.cjs"
  - "**/*.js"
---

Max 400 lines per file and 100 lines per function; past that, split into modules, components or smaller named functions. Test files are exempt.

oxlint enforces both (`max-lines`, `max-lines-per-function`) in the folders each package lints. Check the length yourself elsewhere, such as root `scripts/`, and for Rust: count everything except the items behind `#[cfg(test)]`. When the test module closes the file, that is the lines before it; `#[cfg(test)]` can also sit on a `mod` or `use` at the top, with production code below. Split `foo.rs` into a sibling `foo/` directory.
