#![allow(dead_code)]

//! Keeps the user's OpenCode out of the integration binary.

use std::sync::Once;

/// Point OpenCode discovery at a path that does not exist, for the rest of
/// the process. Every shared seam that builds a service context calls it
/// first: no test here needs OpenCode, and the installed one would record a
/// session in the user's real history on every spawn (`opencode acp`) and
/// read their account on every catalog listing (`opencode models`).
/// Never reset, so a background spawn outliving its test finds no CLI too.
pub fn without_installed_opencode() {
    static NO_OPENCODE: Once = Once::new();
    NO_OPENCODE.call_once(|| {
        opencode_sdk_rs::set_binary_override(Some(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/no-opencode"),
        ));
    });
}
