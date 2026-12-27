//! Opt-in detailed telemetry and an independent monthly audience count.
//! Never attach the tracing subscriber: provider traces can contain prompts and credentials.

mod audience;
mod configuration;
mod daily;
mod feature_routes;
mod features;
pub mod models;
mod payload;
mod preferences;
pub mod routes;
mod runtime;

use std::sync::{Arc, OnceLock};

use crate::domain::settings_store;
use crate::error::AppError;
use crate::shared::diagnostics::{self, DiagnosticCategory, DiagnosticFrame, DiagnosticReport};
use models::{ProductEvent, TelemetryConsent, TelemetryPreferences, TurnOutcome, TurnSummary};
use runtime::{Event, Telemetry};

pub use feature_routes::{command_used, feature_usage_middleware};
pub use features::{FeatureSource, FeatureUse, TrackedFeature};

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
        diagnostics::set_reporter(capture_diagnostic);
        settings_store::on_global_edit(settings_changed);
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            let frames = info
                .location()
                .and_then(diagnostics::source_frame)
                .into_iter()
                .collect();
            diagnostic(DiagnosticCategory::ServicePanic, frames);
            previous(info);
        }));
    }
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
