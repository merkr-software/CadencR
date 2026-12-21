//! OpenCode release detection and self-update (`opencode upgrade`).
//!
//! `opencode upgrade` detects its own install method (curl, npm, brew…); the
//! npm `latest` dist-tag tracks the same releases: `opencode-ai` for 1.x,
//! `@opencode/cli` for 2.x (`opencode-ai` stays on the last 1.x release).

use crate::domain::agents::updates::native_cli::LatestVersionFuture;
use crate::domain::agents::updates::npm::npm_dist_tag_version;

pub(crate) fn latest_version(http: &reqwest::Client) -> LatestVersionFuture<'_> {
    Box::pin(async move {
        let package = (super::bindings().update_package)().await;
        npm_dist_tag_version(http, package, "latest").await
    })
}
