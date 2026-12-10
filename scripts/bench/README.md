# Local ADEMark bench

Measures a packaged CadencR build with ADEMark v2's tests (Track A speed and weight, Track B tokens), next to the
Bare CLI measured on the same machine, without ADEMark's dedicated macOS user, sudo or TCC setup. macOS only (arm64).

## Run

```sh
pnpm bench build --ref main                 # once per commit: builds "Cadencr Bench.app" in a scratch worktree
pnpm bench run --ref main                   # everything: Bare CLI, then the app (about 1 h, B costs real tokens)
pnpm bench run --tests A3,A4,B1 --reps 1    # a smoke run
pnpm bench run --tracks A --skip-bare       # Track A only, no control
pnpm bench report <run-dir>                 # rewrites <run-dir>/report.md from results.json
pnpm test:bench                             # unit tests of the pure parts
```

An A3 or A4 run that misses its end is invalid and re-run, as in ADEMark, up to 4 extra attempts. A test group that
fails is recorded under its tests (`{ error }`) and the next group still runs.

Each run writes `<root>/runs/<time>-<sha>/results.json` (every block with its load average before and after, its
result or error) and `report.md` (each test against ADEMark's leader, the published Bare CLI and the local Bare CLI,
plus the machine factor local / published Bare CLI).

| Variable                              | Default                                       | Meaning                                                           |
| ------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------- |
| `CADENCR_BENCH_ROOT`                  | `$TMPDIR/cadencr-bench`                       | builds, fake homes, runs; must be outside the repository          |
| `CADENCR_BENCH_ADEMARK` (`--ademark`) | `<root>/ademark`, cloned at the pinned commit | ADEMark checkout: arena, replay server, prices, published results |

Requirements: `bun` (replay server), `swiftc` (native helper), `openssl`, a signed-in `claude` (its token is read from
the login keychain and kept in memory), Accessibility for the terminal that runs the bench (native keys and window
size; without it, or with the screen locked, input goes through CDP and the window keeps its own size).

## Isolation

- The bench app is built from a detached scratch worktree under the root, never from a branch checkout. The build
  patches the service port 5004 → 5114 everywhere it is fixed and fails if the patch does not apply exactly.
- It differs from the shipped app: port 5114, productName "Cadencr Bench", appId `com.cadencr.bench`, ad-hoc signature
  (no hardened runtime, no notarization), arm64 only, no telemetry build variables. `build.json` lists this.
- Every session gets a fake `HOME` under the root; the launch is refused unless the sidecar's `--db-path` is inside it.
  Its userData folder (`~/Library/Application Support/Cadencr Bench`) is reset per session.
- Bench apps are quit and cleaned up by identity (PID plus kernel start time, captured at launch): a process that
  reuses one of their PIDs is never signalled. A launch is refused while another "Cadencr Bench" runs. The shipped
  app, its service and other `claude` processes are never signalled.
- Track A talks to ADEMark's replay server through a logging proxy (`ANTHROPIC_BASE_URL`); Track B goes to the real API
  through a capture proxy (`HTTPS_PROXY` and a bench CA trusted only by the agent through `NODE_EXTRA_CA_CERTS`).

## Differences from ADEMark v2

| ADEMark                             | Here                                                                                                                                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Echo timer reads the screen (OCR)   | Ready/echo = the text in the DOM plus two animation frames, on the page clock corrected to the host clock                                             |
| Text on screen (OCR)                | A word counts once visible (in view, not under `visibility: hidden` or opacity 0) and new: a word already in the thread waits for its next occurrence |
| Purge before A1                     | No purge (needs sudo): A1 waits 10 s after the quit                                                                                                   |
| Synthetic OS keys                   | OS keys when the app can be frontmost, else CDP input (`input.mode` in results)                                                                       |
| Plain launch                        | `--remote-debugging-port` added for setup and the DOM probe                                                                                           |
| Bare CLI in Ghostty                 | Bare CLI in a pseudo-terminal: A5 counts the CLIs only, A1 is CLI start to the probe drawn                                                            |
| A10 MB per thread from its own runs | (rest with 20 threads − A5 with 5) / 15                                                                                                               |
