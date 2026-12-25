#!/bin/sh
# Cargo's `runner` for scripts/rust-tests.mjs: note the command, directory and
# environment Cargo would have run a test binary with, without running it.
set -eu
entry=$(mktemp -d "$CADENCR_RUST_TEST_RECORDS/XXXXXXXX")
pwd >"$entry/cwd"
printf '%s\0' "$@" >"$entry/args"
env -0 >"$entry/env"
