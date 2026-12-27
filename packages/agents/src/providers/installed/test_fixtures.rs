//! Shared builders for this module's inline tests.
//!
//! Every test module here needs the same two things — a descriptor value and a
//! file that is actually runnable — so they live once. Tests stay inline beside
//! the code they cover (`.claude/rules/inline-rust-tests.md`); only the
//! scaffolding is shared, following `acp/runtime/test_support.rs`.

use std::path::{Path, PathBuf};

use serde_json::json;

use super::descriptor::ProviderDescriptor;

/// A minimal valid descriptor value: one agent entry plus a local executable.
pub fn descriptor_json(id: &str, command: &str) -> serde_json::Value {
    json!({
        "schema_version": 1,
        "agent": {
            "id": id,
            "name": format!("{id} agent"),
            "version": "1.0.0",
            "description": "an ACP agent",
        },
        "installation": { "executable": { "command": command } },
    })
}

pub fn descriptor(value: serde_json::Value) -> ProviderDescriptor {
    serde_json::from_value(value).expect("descriptor should deserialize")
}

/// Write an executable file into `dir` and return its absolute path, so a
/// descriptor pointing at it resolves without a quarantine.
pub fn runnable_binary(dir: &Path) -> String {
    let path = write_script(
        dir,
        "agent-bin",
        r###"#!/bin/sh
if [ "$1" = "models" ]; then
  printf '%s\n' '[{"id":"model","name":"Model","category":"model","type":"select","currentValue":"fixture/default","options":[{"value":"fixture/default","name":"Fixture Default"}]}]'
  exit 0
fi
exit 0
"###,
    );
    path.to_string_lossy().into_owned()
}

/// Write an executable shell script named `name` into `dir`.
pub fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
    let path = dir.join(name);
    #[cfg(unix)]
    {
        // Create the executable in a separate process. On Linux, a concurrent
        // fork from this test process could inherit a writable fd before
        // close-on-exec, and temporarily cause ETXTBSY when launching the script.
        let status = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "printf '%s' \"$1\" > \"$2\" && chmod 755 \"$2\"",
                "write-script",
                body,
            ])
            .arg(&path)
            .status()
            .expect("start test script writer");
        assert!(status.success(), "write executable test script: {status}");
    }
    #[cfg(not(unix))]
    std::fs::write(&path, body).expect("write test script");
    path
}
