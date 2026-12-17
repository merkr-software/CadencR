# Local ADEMark bench

Measures a packaged CadencR build with ADEMark v2's tests (Track A speed and weight, Track B tokens), next to the
Bare CLI measured on the same machine, without ADEMark's dedicated macOS user, sudo or TCC setup. macOS only (arm64).

## Run

```sh
pnpm bench build --ref main                 # once per commit: builds "Cadencr Bench.app" in a scratch worktree
pnpm bench run --ref main                   # everything: Bare CLI, then the app (about 1 h, B costs real tokens)
pnpm bench run --tests A3,A4,B1 --reps 1    # a smoke run
pnpm bench run --tracks A --skip-bare       # Track A only, no control
pnpm bench run --tests A12 --skip-bare      # A12 leak: an hour of replayed work (--minutes n to shorten)
pnpm bench report <run-dir>                 # rewrites <run-dir>/report.md from results.json
pnpm bench heapdiff <start> <end>           # growth and retainers between two renderer heap snapshots
pnpm test:bench                             # unit tests of the pure parts
```

A12 (`--tracks C` or `--tests A12`, never part of a plain Track A run) relaunches a seeded app with the main
process's inspector on, turns background throttling off so an occluded window stays `visible`, waits for the app to
settle, then replays batches of five streams in new threads (a thread switch every 15 s, then a follow-up turn in one of
the seeded threads) for `--minutes` (60). The sampler splits the app group by process (main, renderer,
GPU, network, other helpers, service and its children; agent CLIs apart). Results: ADEMark's slope over the first
30 min and the slope over the whole window (minute medians, least squares, 95 % interval), every role's slope, a row
every 5 min, the renderer's JS heap and DOM counters every 5 min, the app at rest before and after the window (and
after the end snapshot's GC), `a12-samples.csv`, and renderer heap snapshots before and after the window
(`renderer-start.heapsnapshot`, `renderer-end.heapsnapshot`; `heapdiff` compares them by class, since HeapProfiler is
disabled between them: left on, it holds hundreds of MB in the renderer).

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
- Track A sends requests to a fixed ADEMark replay server through a logging proxy (`ANTHROPIC_BASE_URL`).
  The proxy accepts origin-form paths and rejects tunnels.
- Track B uses a capture proxy (`HTTPS_PROXY` and a bench CA trusted only by the agent through `NODE_EXTRA_CA_CERTS`).
  It accepts only `CONNECT api.anthropic.com:443` and rejects plaintext HTTP and other destinations.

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
| A12 read during Track C (real API)  | Its own block of replayed streams, 60 min by default; the 30-min slope is the ADEMark value                                                           |
