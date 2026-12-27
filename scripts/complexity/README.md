# Code complexity checks

Run from the repository root with Git and CPython 3.10–3.14 on macOS or glibc
Linux (x64 or arm64).

```sh
pnpm run check:complexity                        # check working tree
pnpm run check:complexity -- --staged --base HEAD  # check staged index (what pre-commit runs)
pnpm run check:complexity -- --tighten           # retire unused allowances
pnpm run check:complexity -- --inventory         # print full inventory without failing
pnpm run check:complexity -- --with-tests        # run scripts/complexity unit tests first
```

`scripts/check-complexity.mjs` installs the hash-pinned wheels from
`scripts/complexity/requirements.txt` once into a shared cached virtual
environment (`~/.cadencr/cache/complexity/` on macOS,
`${XDG_CACHE_HOME:-~/.cache}/cadencr/complexity/` on Linux, falling back to
`.cadencr/complexity-cache/` when the cache root is not writable) and reuses it
across worktrees and offline runs. Set `CADENCR_COMPLEXITY_VENV` to use an
existing virtual environment or bootstrap into a custom path instead.

The local pre-commit hook (`.husky/pre-commit` -> `scripts/pre-commit.mjs`)
runs `node scripts/check-complexity.mjs --staged --base HEAD --quiet` whenever
staged changes touch measured `.ts`, `.tsx`, or `.rs` sources, and adds
`--with-tests` for non-doc changes under `scripts/complexity/`,
`scripts/check-complexity.mjs`, `scripts/complexity-*.mjs`, root tooling files,
or when `CADENCR_PRECOMMIT_FULL=1` is set (`scripts/complexity/*.md` stays
docs-only).

To invoke the Python module directly in a disposable virtual environment (as CI
does):

```sh
python3 -m venv .cadencr/complexity
source .cadencr/complexity/bin/activate
python -m pip install --only-binary=:all: --require-hashes -r scripts/complexity/requirements.txt
python -m unittest discover -s scripts/complexity
python scripts/complexity --check --json .cadencr/complexity.json
```

Omit `--check` for an inventory. Pass `--quiet` for a single-line status summary
(omitting the top-ten tables and history scan unless `--json` is also passed;
appending a `--tighten` hint when unused allowances remain). The console lists
the ten highest values per metric. The JSON includes every measured function,
source locations, all cyclic edges, clone groups, small files by directory, code
line counts and Git counts. The required CI scripts job saves this report as the
`complexity` artifact for 14 days, including on budget failures.

By default, the scan reads the working copies of **tracked** Rust, TypeScript
and TSX files under `packages/*/{src,electron}` and `plugins/providers/*/src`.
With `--staged`, it reads both the production sources and `baseline.json` /
`cycle_edges.txt` directly from the Git index (honoring `GIT_INDEX_FILE` during
`git commit -a` and `git commit --only`), so unstaged working-tree edits neither
hide nor falsely trigger regressions. Stage new files before checking. Test
paths, fixtures, declarations, generated clients, route trees and Rust items
marked with `#[cfg(test)]`, `#[test]` or `#[tokio::test]` are excluded. Syntax
errors in analyzed code fail the scan.

## Interpreting the measurements

| Metric                | Measurement                                                                                              | Default budget     |
| --------------------- | -------------------------------------------------------------------------------------------------------- | ------------------ |
| Cyclomatic complexity | One per function or closure plus decisions. Nested functions have independent scores.                    | 20 per function    |
| Dependency cycles     | Directed imports inside strongly connected components spanning multiple files                            | Zero cyclic edges  |
| Domain links          | Files of a service layer that use modules of a higher layer, per pair of layers                          | Zero               |
| Duplication           | Identical function bodies of at least 100 syntax tokens, ignoring comments and whitespace between tokens | One copy per body  |
| Fragmentation         | Files with 1–20 lines containing token starts, directly in the same directory                            | Five per directory |
| Change frequency      | Commits touching each current path                                                                       | Informational      |
| Co-changes            | Commits touching both paths, excluding commits touching more than 20 measured files                      | Informational      |

Decisions include conditionals, conditional loops, each non-default switch case,
catch clauses, ternaries, short-circuit binary operators, Rust `?`, match guards
and the number of match arms beyond the first. Rust macros are unexpanded.
Repeated names within a scope are ranked by score to tolerate line moves.

The import graph resolves relative TS imports and re-exports, desktop `@/`,
and Rust `use` paths starting at `crate`, `self` or `super` (including groups).
It omits type-only TS imports, dynamic loading, external packages, Rust module
declarations and fully qualified references outside imports. A cycle is a
structural signal and may involve re-exports. Duplication detects entire bodies,
so partial or renamed copies can escape detection. Review small files together
with their co-change counts before deciding whether to consolidate them.

### Domain links

`domains.py` orders the layers of the Rust service and assigns each module to one. A
new module under `packages/service/src/domain/` must be added there. A link counts once
per file and higher layer, from `use` declarations and from full `crate::` paths in
code and macros. References from a layer to the server (`AppState`) count
only for the layers in `CLOSED`. The domains are crates, where the compiler refuses these
links: the server is the only layer left in the service.

Git counts cover up to 200 non-merge commits available from HEAD. Renames use
their current path without following earlier names. A shallow clone may have
less history. The report records the sample size. Neither count affects CI.

## Maintaining the baseline

`baseline.json` holds thresholds and existing exceptions. `cycle_edges.txt`
lists individual allowed edges. New exceptions or growth above an existing
allowance fail `--check` even when another exception disappears. A renamed
function has a new identity. A file Git sees as moved keeps its allowances: stage the
move, then run `--tighten` to rewrite its paths in the baseline. Inspect the reported path and line, then
reduce the score, break the dependency or consolidate the duplicated logic.

After improving a metric, run `python scripts/complexity --tighten` and review
the baseline diff with the code change. This command only lowers or removes
allowances and refuses to write on regressions. Until retired, an allowance
remains available to that same identity. PR checks pass `--base <base-sha>`
to reject increases to the checked-in allowances once the base contains the
baseline. Check thresholds and parser changes as policy changes during review.
