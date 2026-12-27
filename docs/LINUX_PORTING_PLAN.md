# Linux packages: state, release and testing

How the Linux desktop builds are packaged, released and tested, and what does not
work yet. Companion docs: [LINUX_SETUP.md](./LINUX_SETUP.md) (run from source) and
[qa/LINUX_RELEASE_CHECKLIST.md](./qa/LINUX_RELEASE_CHECKLIST.md) (manual pass on a
published alpha).

Linux is an alpha: x86-64 AppImage, DEB and RPM, plus a server archive for machines
without a desktop session. arm64 packages build locally for testing only (Docker on
Apple Silicon). Windows has no native package.

## How Linux differs

| Area | Behavior |
|---|---|
| Paths | XDG data, config and cache directories through `packages/app-paths-rs` (Rust) and `electron/main/app-paths.ts`. |
| Agent discovery | Login-shell environment hydration (shell read from the passwd database) and the Linux install directories (`/usr/bin`, `/snap/bin`, `~/.cargo/bin`, `~/.local/share/pnpm`). |
| Window | Frameless, with app-owned controls. X11 is forced because Wayland drifts when an embedded browser scrolls (`electron/main/linux-ozone-platform.ts`); an explicit `--ozone-platform` wins. |
| Keyboard | Bare Ctrl chords belong to the shell while the terminal has focus; terminal actions use Ctrl+Shift or Ctrl+Alt. |
| Runtime | AppImage and Electron variables are stripped from the sidecar's environment. |
| Terminal | WebGPU when the GPU allows it, otherwise xterm with a notice once per session. |

## Packages

- The sidecar and the `cadencr` command line are staged per architecture
  (`@cadencr/service build:sidecars`); `after-pack` refuses a binary of another architecture.
- DEB and RPM depend on `git` and `lsof`, link `/usr/bin/cadencr` to the command line and
  install an AppArmor profile. RPM dependencies are library sonames, so one package installs
  on Fedora, RHEL/Rocky and openSUSE.
- The AppImage needs FUSE 2 (`libfuse2t64` on Ubuntu 24.04 and later). Without it,
  `./Cadencr-*.AppImage --appimage-extract` then `./squashfs-root/AppRun` runs the app.
  Prefer the DEB or RPM where one applies.

`pnpm build:local:linux` builds the AppImage and the DEB of the checkout, then installs the
DEB with `sudo apt install --reinstall`; `CADENCR_LOCAL_INSTALL_DRY_RUN=1` skips the
installation. It leaves out the RPM, which needs `rpmbuild`. Always package a release
sidecar: a debug one loads `packages/service/.env`, whose token differs from the one Electron
generates, and the app stops on `Health check failed after 60 retries at
http://127.0.0.1:5004`.

## Release

1. `desktop-release.yml` publishes macOS as the immutable `vX.Y.Z` release (`Latest`).
2. `gh workflow run desktop-linux-release.yml -f release_tag=vX.Y.Z`, run by hand, builds
   that tag on `ubuntu-22.04` (glibc 2.35). It refuses a draft desktop release or an existing
   `vX.Y.Z-linux-alpha` tag or release.
3. It verifies every asset on a draft, publishes it as the immutable
   `vX.Y.Z-linux-alpha` prerelease without changing `Latest`, and links it from the notes of
   `vX.Y.Z`. The prerelease also carries `cadencr-server-<version>-linux-x64.tar.gz` and its
   checksum, which `cadencr serve` and `cadencr update` use.
4. After the [manual checklist](./qa/LINUX_RELEASE_CHECKLIST.md), set `LINUX_ALPHA_RELEASE`
   in `packages/landing/src/lib/downloads.ts`. While it is `null`, the site shows no Linux
   download.

Installed Linux builds follow the `linux-alpha` prerelease channel; macOS updates keep using
`/releases/latest`.

## Known limits

- **AppImage sandbox.** AppArmor's restriction on unprivileged user namespaces (Ubuntu 24.04
  and later) can stop the AppImage with a `chrome-sandbox` SUID error. DEB and RPM carry a
  profile for it. `--no-sandbox` starts the AppImage for a local test, not for normal use.
- **WebGPU terminal.** Xvfb has no adapter, so no automated layer covers WebGPU rendering
  on Mesa or NVIDIA: check it on real machines.
- **Wayland.** The X11 switch is verified under Xvfb only; the manual checklist covers a
  Wayland session.
- **Fixed sidecar port.** The packaged app uses `127.0.0.1:5004`. A sidecar left by a crashed
  launch, or a running `cadencr serve`, blocks the next start (`already in use`).
- **inotify.** Recursive watchers report an actionable error when the system limit is
  reached; there is no polling fallback.
- **Provider plugins.** Managed connectors run under an address-space limit (`RLIMIT_AS`),
  which a Bun or wasm agent can hit.
- **arm64.** Not released. The arm64 AppImage runtime (`appimage-12.0.1`) links `libz.so`
  instead of `libz.so.1`, so it starts only where zlib's development package is installed.
  Tab backends have no `linux-aarch64` target, so about 35 `plugin_tabs` and `registry-core`
  tests fail there by design.
- **Remote access.** Firewalld blocks the port by default on Fedora, and the app does not
  say so.

## Testing

Four layers; each catches what the previous cannot.

1. **Unit tests with an injected platform — every PR, both OSes.** Platform branches take
   the OS (or env) as a parameter so macOS developers run the Linux branch and vice versa
   (`childProcessEnv(env, platform)`, `isShellControlChord(event, isMac)`,
   `detectLinuxInstallType(env, path)`). Never read `process.platform` in a test without
   simulating it. CI runs the Rust and vitest suites on `ubuntu-latest`, which also
   executes `cfg(target_os = "linux")` code that macOS cannot compile.
2. **Linux container on a developer machine — before pushing Linux-sensitive changes.**
   `scripts/linux-container.sh` builds a Debian 12 image and runs, on the host's arch
   (arm64 natively on Apple Silicon). Each checkout syncs into its own Docker volume
   (tree, `node_modules`, Cargo target; `volume` prints it, `clean` removes it), so
   worktrees never overwrite each other's build. `prune --dry-run` lists the
   repository's volumes of worktrees git no longer knows; `prune` removes them:
   - `rust-test`, `clippy`, `vitest`, `scripts` — the same suites as CI, on Linux; `run <command>`
     and `shell` for anything else;
   - `package` — release sidecar + AppImage/DEB/RPM;
   - `smoke` — `scripts/smoke-linux-packages.sh`: AppImage payload, real DEB installs
     on Debian 12 / Ubuntu 22.04 / 24.04, RPM installs on Fedora, Rocky 9 and openSUSE, every
     library the Electron binary links resolving (`ldd`), updater package identity,
     `latest-linux.yml` entries;
   - `e2e` — `scripts/linux-container/e2e-launch.mjs` boots the installed DEB and the
     AppImage (FUSE-mounted when the Docker host has `/dev/fuse`, extracted otherwise) under Xvfb with an empty `HOME` and checks over CDP that the window loads,
     the sidecar answers authenticated `/api/health`, data lands under XDG (never
     `~/.cadencr`), app-owned window controls are on, and no AppImage variable reaches
     the sidecar.
3. **Linux alpha workflow — every Linux release, by hand.** `desktop-linux-release.yml`
   smoke tests the sidecar and the packages before it publishes. With `build_only` it stops
   there and publishes nothing.
4. **Manual pass on real machines — every release candidate.** What containers cannot
   show: GPU rendering, Wayland/X11 sessions, desktop integration (menu entry, icon,
   notifications, file drops), AppArmor, the update chain across two real versions.
   Follow [qa/LINUX_RELEASE_CHECKLIST.md](./qa/LINUX_RELEASE_CHECKLIST.md).
