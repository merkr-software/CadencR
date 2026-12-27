//! Provides the tab SDK and kit archives that `plugin_tabs/scaffold.rs` embeds.
//!
//! Git does not track them. Release and local app builds rebuild them first; every other
//! build only needs them to exist, so nothing here follows the sources they are made from.
use std::fs::File;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

const ARCHIVES: [&str; 2] = ["cadencr-tab-sdk.tgz", "cadencr-tab-kit.tgz"];

fn main() {
    let started = SystemTime::now();
    let package =
        PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").expect("manifest directory"));
    let vendor = package.join("../service/resources/plugin-tabs/vendor");
    let archives = ARCHIVES.map(|name| vendor.join(name));
    for archive in &archives {
        println!("cargo::rerun-if-changed={}", archive.display());
    }
    if archives.iter().all(|archive| archive.is_file()) {
        return;
    }
    let script = package.join("../../scripts/vendor-tab-packages.mjs");
    if let Err(error) = build(&script, &archives, started) {
        println!("cargo::error=could not build the missing custom tab SDK and kit archives");
        println!("cargo::error=run `pnpm install`, then `pnpm vendor:tab-packages`");
        for line in error.lines().filter(|line| !line.trim().is_empty()) {
            println!("cargo::error={line}");
        }
    }
}

fn build(script: &Path, archives: &[PathBuf], started: SystemTime) -> Result<(), String> {
    let output = Command::new("node")
        .arg(script)
        .arg("--if-missing")
        .output()
        .map_err(|error| format!("could not start node: {error}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    // Cargo compares these dates with the moment it launched this script: a file written since
    // would run it, and recompile the crate, a second time. Just before that moment is enough,
    // and still newer than whatever another profile or target directory compiled earlier.
    let before = started - Duration::from_secs(10);
    for archive in archives {
        File::options()
            .write(true)
            .open(archive)
            .and_then(|file| file.set_modified(before))
            .map_err(|error| format!("{}: {error}", archive.display()))?;
    }
    Ok(())
}
