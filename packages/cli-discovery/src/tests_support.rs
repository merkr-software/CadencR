//! Shared helpers for the crate's inline unit tests.
//!
//! Compiled only under `cfg(test)`. Production code never references this
//! module. It exists solely so the per-module `#[cfg(test)]` blocks can reuse
//! the same fixture builders instead of duplicating them.

use std::path::{Path, PathBuf};

use crate::types::DiscoverySpec;

pub(crate) fn make_executable_with_body(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    // Written by another process: on Linux, a child another test forks meanwhile
    // would inherit our writable descriptor, and running the file fails
    // (ETXTBSY) until that child is gone. Absolute paths: some tests replace PATH.
    let status = std::process::Command::new("/bin/sh")
        .args([
            "-c",
            "printf '%s' \"$1\" > \"$2\" && /bin/chmod 755 \"$2\"",
            "make-executable",
            body,
        ])
        .arg(&path)
        .status()
        .unwrap();
    assert!(status.success(), "write {}: {status}", path.display());
    path
}

pub(crate) fn dummy_spec() -> DiscoverySpec {
    DiscoverySpec::builder()
        .bin_name("thing".to_string())
        .well_known_relative_to_home(vec![".thing/local".to_string()])
        .well_known_absolute(Vec::new())
        .version_args(vec!["--version".to_string()])
        .build()
}
