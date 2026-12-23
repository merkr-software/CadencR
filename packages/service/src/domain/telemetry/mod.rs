//! Opt-in detailed telemetry and an independent monthly audience count.
//! Never attach the tracing subscriber: provider traces can contain prompts and credentials.

mod audience;
mod configuration;
mod daily;
mod feature_routes;
mod features;
mod git_subcommand;
pub mod models;
mod payload;
mod preferences;
pub mod routes;
mod runtime;

use std::sync::{Arc, OnceLock};

use crate::error::AppError;
use models::{
    DiagnosticCategory, DiagnosticFrame, DiagnosticReport, ProductEvent, TelemetryConsent,
    TelemetryPreferences, TurnOutcome, TurnSummary,
};
use runtime::{Event, Telemetry};

pub use feature_routes::{command_used, feature_usage_middleware};
pub use features::{FeatureSource, FeatureUse, TrackedFeature};
pub use git_subcommand::GitSubcommand;

static TELEMETRY: OnceLock<Arc<Telemetry>> = OnceLock::new();
static MUTATION: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Only the HTTP server calls this, after settings initialization; never MCP subprocesses.
pub fn initialize(app_version: Option<&str>) {
    let runtime = Telemetry::new(
        configuration::Configuration::from_env(app_version),
        preferences::path(),
    );
    if TELEMETRY.set(runtime.clone()).is_ok() {
        runtime.spawn();
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let frames = info.location().and_then(source_frame).into_iter().collect();
            diagnostic(DiagnosticCategory::ServicePanic, frames);
            previous(info);
        }));
    }
}

/// Only CadencR service source positions (`src/…`): no dependency, toolchain or machine paths.
pub fn source_frame(location: &std::panic::Location<'_>) -> Option<DiagnosticFrame> {
    Some(DiagnosticFrame {
        filename: service_source_path(location.file())?.into(),
        lineno: location.line(),
        colno: location.column(),
    })
}

fn service_source_path(path: &str) -> Option<&str> {
    // rustc keeps the host manifest's relative path to the shared source tree.
    let filename = path
        .rsplit_once("packages/host/../service/")
        .or_else(|| path.rsplit_once("packages/service/"))
        .map_or(path, |(_, relative)| relative);
    (filename.starts_with("src/")
        && filename.len() <= 180
        && !filename
            .split('/')
            .any(|part| matches!(part, "" | "." | ".."))
        && filename
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/_.-".contains(&b)))
    .then_some(filename)
}

pub fn snapshot() -> Result<TelemetryPreferences, AppError> {
    TELEMETRY
        .get()
        .ok_or_else(|| AppError::ServiceUnavailable("Telemetry is not initialized".into()))?
        .snapshot()
}

pub async fn update(
    consent: Option<TelemetryConsent>,
    reset: bool,
) -> Result<TelemetryPreferences, AppError> {
    let _guard = MUTATION.lock().await;
    let runtime = TELEMETRY
        .get()
        .ok_or_else(|| AppError::ServiceUnavailable("Telemetry is not initialized".into()))?;
    if consent.is_some_and(|consent| consent.audience_enabled == Some(false)) {
        runtime.revoke_audience();
    }
    runtime.clear();
    let result = preferences::update(consent, reset).await;
    runtime.clear();
    result?;
    runtime.session_started();
    runtime.snapshot()
}

/// Called only after local desktop authentication; service/MCP startup is not activity.
pub async fn activity(pool: &sqlx::SqlitePool) {
    let Some(runtime) = TELEMETRY.get() else {
        return;
    };
    {
        let _guard = MUTATION.lock().await;
        runtime.activity().await;
    }
    if !runtime.daily_activity_due() {
        return;
    }
    match daily::read(pool).await {
        Ok(summary) => runtime.capture(Event::Product(ProductEvent::AppActiveDaily(summary))),
        Err(error) => {
            tracing::warn!(%error, "could not summarize the daily activity");
            runtime.fail_usage();
        }
    }
}

/// A person or an agent used `feature`. Sent once per UTC day and source.
pub fn feature_used(feature: TrackedFeature, source: FeatureSource) {
    product(ProductEvent::FeatureUsed(feature, source));
}

pub fn capture_diagnostic(report: DiagnosticReport) {
    if let Some(runtime) = TELEMETRY.get() {
        runtime.capture(Event::Diagnostic(report));
    }
}

pub fn diagnostic(category: DiagnosticCategory, frames: Vec<DiagnosticFrame>) {
    capture_diagnostic(DiagnosticReport {
        category,
        frames,
        build_id: None,
        tag: None,
    });
}

pub fn product(event: ProductEvent) {
    if let Some(runtime) = TELEMETRY.get() {
        runtime.capture(Event::Product(event));
    }
}

pub fn provider_ready() {
    if let Some(runtime) = TELEMETRY.get() {
        runtime.provider_ready();
    }
}

/// Raw settings edits may revoke consent without passing through the dedicated UI.
pub fn settings_changed() {
    if let Some(runtime) = TELEMETRY.get() {
        runtime.settings_changed();
    }
}

pub async fn turn_completed(summary: TurnSummary) {
    let _guard = MUTATION.lock().await;
    let Some(runtime) = TELEMETRY.get() else {
        return;
    };
    let Ok(snapshot) = runtime.snapshot() else {
        // An unreadable preference cannot authorize telemetry delivery.
        return;
    };
    if snapshot.decision_version.is_none_or(|version| version < 1)
        || !snapshot.usage_enabled
        || !snapshot.usage_configured
    {
        return;
    }
    runtime.capture(Event::Product(ProductEvent::TurnCompleted(summary)));
    if matches!(summary.outcome, TurnOutcome::Completed) {
        match preferences::claim_first_turn().await {
            Ok(true) => runtime.capture(Event::Product(ProductEvent::FirstTurnCompleted)),
            Ok(false) => {}
            Err(_) => runtime.fail_usage(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::service_source_path;

    #[test]
    fn host_and_facade_frames_keep_only_the_service_source_path() {
        for path in [
            "src/error.rs",
            "packages/service/src/error.rs",
            "packages/host/../service/src/error.rs",
            "/worktree/packages/host/../service/src/error.rs",
        ] {
            assert_eq!(service_source_path(path), Some("src/error.rs"));
        }
        for path in [
            "/private/src/error.rs",
            "packages/codex/src/error.rs",
            "packages/host/../service/src/../../private.rs",
            "/rustc/library/core/src/panicking.rs",
        ] {
            assert_eq!(service_source_path(path), None);
        }
    }
}
