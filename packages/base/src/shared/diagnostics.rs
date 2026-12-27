//! What a failure may tell telemetry: a category, CadencR source positions and
//! a tag from a fixed list, never a message, an argument or an output.
//!
//! Errors build these reports without knowing who sends them: telemetry
//! registers itself as the reporter when the server starts it.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

mod database_failure;
mod git_subcommand;

pub use database_failure::DatabaseFailure;
pub use database_failure::{primary_code, SQLITE_BUSY, SQLITE_LOCKED};
pub use git_subcommand::GitSubcommand;

static REPORTER: OnceLock<fn(DiagnosticReport)> = OnceLock::new();

/// Receive every report from now on. The first reporter stays.
pub fn set_reporter(reporter: fn(DiagnosticReport)) {
    if REPORTER.set(reporter).is_err() {
        tracing::warn!("diagnostics already have a reporter");
    }
}

/// Hand `report` to the reporter. Without one (MCP subprocesses, tests, a
/// server still starting) nothing is kept.
pub fn report(report: DiagnosticReport) {
    if let Some(reporter) = REPORTER.get() {
        reporter(report);
    }
}

/// The wire contract deliberately has no message, URL, context or arbitrary properties.
#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticReport {
    pub category: DiagnosticCategory,
    #[serde(default)]
    pub frames: Vec<DiagnosticFrame>,
    pub build_id: Option<String>,
    /// Service-only: the failure's curated tag. Never part of the wire
    /// contract, so a client cannot set it.
    #[serde(skip)]
    pub tag: Option<DiagnosticTag>,
}

/// A service failure's Sentry tag: a fixed name and a value from a fixed
/// list, never from the failure's message, arguments or output.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiagnosticTag {
    /// The subcommand of the Git command that failed.
    GitSubcommand(GitSubcommand),
    /// The kind of database failure: `sqlx` variant or SQLite primary code.
    DatabaseFailure(DatabaseFailure),
}

impl DiagnosticTag {
    pub fn name(self) -> &'static str {
        match self {
            Self::GitSubcommand(_) => "git_subcommand",
            Self::DatabaseFailure(_) => "database_failure",
        }
    }

    pub fn value(self) -> &'static str {
        match self {
            Self::GitSubcommand(subcommand) => subcommand.as_str(),
            Self::DatabaseFailure(failure) => failure.as_str(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct DiagnosticFrame {
    pub filename: String,
    pub lineno: u32,
    pub colno: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum DiagnosticCategory {
    ReactBoundary,
    RendererUnhandledError,
    RendererUnhandledRejection,
    RendererRecoverable,
    ElectronMain,
    ElectronPreload,
    RendererProcessExit,
    ServiceProcessExit,
    ServiceInternal,
    ServiceDatabase,
    /// SQLite busy or locked, or the connection pool timed out.
    ServiceDatabaseBusy,
    ServiceGit,
    ServicePanic,
}

impl DiagnosticCategory {
    /// Exhaustive: a client may submit every category but `service` ones, so
    /// a new category must say which process it belongs to.
    pub fn process(self) -> &'static str {
        match self {
            Self::ReactBoundary
            | Self::RendererUnhandledError
            | Self::RendererUnhandledRejection
            | Self::RendererRecoverable => "renderer",
            Self::ElectronMain | Self::RendererProcessExit | Self::ServiceProcessExit => "main",
            Self::ElectronPreload => "preload",
            Self::ServiceInternal
            | Self::ServiceDatabase
            | Self::ServiceDatabaseBusy
            | Self::ServiceGit
            | Self::ServicePanic => "service",
        }
    }
}

/// The domains of the service, each a crate in `packages/<name>/`.
const DOMAIN_CRATES: [&str; 10] = [
    "git",
    "agents",
    "projects",
    "conversations",
    "plugins",
    "mesh",
    "schedules",
    "editor",
    "terminal",
    "mcp",
];

/// Only CadencR service source positions, `src/…` in the service and its base and
/// `packages/<name>/src/…` in a domain: no dependency, toolchain or machine paths.
pub fn source_frame(location: &std::panic::Location<'_>) -> Option<DiagnosticFrame> {
    Some(DiagnosticFrame {
        filename: service_source_path(location.file())?.into(),
        lineno: location.line(),
        colno: location.column(),
    })
}

fn service_source_path(path: &str) -> Option<&str> {
    let domains = DOMAIN_CRATES.map(|name| (format!("packages/{name}/"), true));
    // rustc keeps the host manifest's relative path to the shared source tree.
    let service = [
        "packages/base/",
        "packages/service/",
        "packages/host/../service/",
    ]
    .map(|root| (root.to_string(), false));
    // The last crate of the path: the checkout may sit in a folder named like one.
    let (crate_start, sources, is_domain) = domains
        .into_iter()
        .chain(service)
        .filter_map(|(root, is_domain)| {
            let start = path.rfind(&root)?;
            Some((start, start + root.len(), is_domain))
        })
        .max()
        .unwrap_or_default();
    let filename = &path[if is_domain { crate_start } else { sources }..];
    (path[sources..].starts_with("src/")
        && filename.len() <= 180
        && !filename
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
        && filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b)))
    .then_some(filename)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_response_reaches_the_registered_reporter() {
        static RECEIVED: std::sync::Mutex<Vec<DiagnosticReport>> =
            std::sync::Mutex::new(Vec::new());
        set_reporter(|report| RECEIVED.lock().unwrap().push(report));
        let line = line!() + 1;
        let error = crate::error::AppError::internal("private detail");
        let response = axum::response::IntoResponse::into_response(error);
        assert_eq!(
            response.status(),
            axum::http::StatusCode::INTERNAL_SERVER_ERROR
        );
        // Other tests may fail requests of their own meanwhile.
        assert!(RECEIVED.lock().unwrap().iter().any(|report| {
            report.category == DiagnosticCategory::ServiceInternal
                && report.frames.iter().any(|frame| {
                    frame.filename == "src/shared/diagnostics.rs" && frame.lineno == line
                })
        }));
    }

    #[test]
    fn host_and_facade_frames_keep_only_the_service_source_path() {
        for path in [
            "src/error.rs",
            "packages/base/src/error.rs",
            "/worktree/packages/base/src/error.rs",
            "packages/service/src/error.rs",
            "packages/host/../service/src/error.rs",
            "/worktree/packages/host/../service/src/error.rs",
            "/Users/alice/packages/git/src/secret-client/cadencr/packages/service/src/error.rs",
            "/Users/alice/packages/git/src/secret-client/cadencr/packages/base/src/error.rs",
        ] {
            assert_eq!(service_source_path(path), Some("src/error.rs"));
        }
        for path in [
            "/private/src/error.rs",
            "packages/codex/src/error.rs",
            "packages/git/tests/error.rs",
            "packages/git/src/../../private.rs",
            "/Users/alice/packages/git/src/secret-client/packages/service/build.rs",
            "packages/host/../service/src/../../private.rs",
            "/rustc/library/core/src/panicking.rs",
        ] {
            assert_eq!(service_source_path(path), None);
        }
    }

    #[test]
    fn domain_frames_name_their_crate() {
        for name in DOMAIN_CRATES {
            let source = format!("packages/{name}/src/state.rs");
            assert_eq!(service_source_path(&source), Some(source.as_str()));
            for checkout in [
                "/worktree",
                "/Users/alice/packages/git/src/secret-client/cadencr",
                "/Users/alice/packages/service/src/secret-client/cadencr",
            ] {
                let built_there = format!("{checkout}/{source}");
                assert_eq!(service_source_path(&built_there), Some(source.as_str()));
            }
        }
    }

    #[test]
    fn service_categories_belong_to_the_service() {
        for (category, name) in [
            (DiagnosticCategory::ServiceInternal, "service_internal"),
            (DiagnosticCategory::ServiceDatabase, "service_database"),
            (
                DiagnosticCategory::ServiceDatabaseBusy,
                "service_database_busy",
            ),
            (DiagnosticCategory::ServiceGit, "service_git"),
            (DiagnosticCategory::ServicePanic, "service_panic"),
        ] {
            assert_eq!(serde_json::to_value(category).unwrap(), name);
            assert_eq!(category.process(), "service", "{name}");
            let parsed: DiagnosticCategory = serde_json::from_value(name.into()).unwrap();
            assert_eq!(parsed, category);
        }
        assert_eq!(DiagnosticCategory::ReactBoundary.process(), "renderer");
    }
}
