mod delivery;

use std::collections::{HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::error::AppError;

use super::configuration::Configuration;
use super::features::{FeatureSource, TrackedFeature};
#[cfg(test)]
use super::models::DeliveryStatus;
use super::models::{status, ProductEvent, TelemetryPreferences};
use super::{payload, preferences};
use crate::shared::diagnostics::DiagnosticReport;

pub(super) enum Event {
    Diagnostic(DiagnosticReport),
    Product(ProductEvent),
}

/// Each has its own budget, so a long run of turns cannot make features look unused.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Channel {
    Diagnostics,
    Usage,
    /// Sent once per UTC day, which bounds a run by itself.
    Daily,
}

impl Channel {
    const COUNT: usize = 3;

    fn index(self) -> usize {
        self as usize
    }

    fn per_run(self) -> u16 {
        [20, 200, u16::MAX][self.index()]
    }

    fn per_minute(self) -> u16 {
        [5, 30, 30][self.index()]
    }

    /// Sentry or PostHog, as `State::failed` and Settings report them.
    fn destination(self) -> usize {
        usize::from(self != Self::Diagnostics)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum DailyKey {
    Active,
    Feature(TrackedFeature, FeatureSource),
}

/// What this run already sent today. Restarting may send it again: PostHog
/// counts installations and days, not events.
#[derive(Default)]
struct SentToday {
    day: Option<chrono::NaiveDate>,
    keys: HashSet<DailyKey>,
}

impl SentToday {
    fn contains(&mut self, key: DailyKey, today: chrono::NaiveDate) -> bool {
        if self.day != Some(today) {
            self.day = Some(today);
            self.keys.clear();
        }
        self.keys.contains(&key)
    }
}

impl Event {
    fn channel(&self) -> Channel {
        match self {
            Self::Diagnostic(_) => Channel::Diagnostics,
            Self::Product(_) if self.daily_key().is_some() => Channel::Daily,
            Self::Product(_) => Channel::Usage,
        }
    }

    fn daily_key(&self) -> Option<DailyKey> {
        match self {
            Self::Product(ProductEvent::AppActiveDaily(_)) => Some(DailyKey::Active),
            Self::Product(ProductEvent::FeatureUsed(feature, source)) => {
                Some(DailyKey::Feature(*feature, *source))
            }
            _ => None,
        }
    }
}

struct Pending {
    event: Event,
    identity: String,
    cancellation: CancellationToken,
    created: Instant,
}

struct State {
    pending: VecDeque<Pending>,
    cancellation: CancellationToken,
    failed: [bool; 2],
    counts: [u16; Channel::COUNT],
    minute_counts: [u16; Channel::COUNT],
    minute: Instant,
    sent_today: SentToday,
    session_started: bool,
    provider_ready: bool,
    observed: ConsentIdentity,
}

type ConsentIdentity = (bool, bool, Option<u32>, Option<String>);

fn consent_identity(path: &std::path::Path) -> ConsentIdentity {
    let stored = preferences::read(path).unwrap_or_default();
    (
        stored.diagnostics_enabled,
        stored.usage_enabled,
        stored.decision_version,
        stored.installation_id,
    )
}

pub(super) struct Telemetry {
    pub config: Configuration,
    path: PathBuf,
    state: Mutex<State>,
    wake: Notify,
    client: Option<reqwest::Client>,
    audience: Arc<super::audience::Audience>,
}

impl Telemetry {
    pub fn new(config: Configuration, path: PathBuf) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(3))
            .retry(reqwest::retry::never())
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .build()
            .ok();
        Self::with_client(config, path, client)
    }

    fn with_client(
        config: Configuration,
        path: PathBuf,
        client: Option<reqwest::Client>,
    ) -> Arc<Self> {
        let observed = consent_identity(&path);
        let audience =
            super::audience::Audience::new(path.clone(), config.posthog.clone(), client.clone());
        Arc::new(Self {
            audience,
            config,
            path,
            client,
            wake: Notify::new(),
            state: Mutex::new(State {
                pending: VecDeque::new(),
                cancellation: CancellationToken::new(),
                failed: [false; 2],
                counts: [0; Channel::COUNT],
                minute_counts: [0; Channel::COUNT],
                minute: Instant::now(),
                sent_today: SentToday::default(),
                session_started: false,
                provider_ready: false,
                observed,
            }),
        })
    }

    pub fn spawn(self: &Arc<Self>) {
        let telemetry = self.clone();
        tokio::spawn(async move {
            telemetry.run().await;
        });
        self.session_started();
    }

    pub fn snapshot(&self) -> Result<TelemetryPreferences, AppError> {
        let stored = preferences::read(&self.path)?;
        let client_unavailable = self.client.is_none();
        let decided = stored.decision_made();
        let failed = self.state.lock().unwrap_or_else(|p| p.into_inner()).failed;
        let diagnostics_configured = self.config.sentry.is_some();
        let usage_configured = self.config.posthog.is_some();
        Ok(TelemetryPreferences {
            diagnostics_enabled: stored.diagnostics_enabled,
            usage_enabled: stored.usage_enabled,
            audience_enabled: stored.audience_enabled,
            decision_version: stored.decision_version,
            audience_configured: self.audience.configured(),
            audience_status: self
                .audience
                .status(stored.audience_enabled, client_unavailable),
            installation_id: stored.installation_id,
            diagnostics_configured,
            usage_configured,
            diagnostics_status: status(
                stored.diagnostics_enabled && decided,
                diagnostics_configured,
                failed[0],
                client_unavailable,
            ),
            usage_status: status(
                stored.usage_enabled && decided,
                usage_configured,
                failed[1],
                client_unavailable,
            ),
            service_log: crate::shared::service_log::status(),
        })
    }

    /// Cancel before AND after durable mutations so nothing observed mid-write survives.
    pub fn clear(&self) {
        self.audience.settings_changed();
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state.cancellation.cancel();
        state.cancellation = CancellationToken::new();
        state.pending.clear();
        state.failed = [false; 2];
        state.sent_today = SentToday::default();
        state.observed = consent_identity(&self.path);
    }

    pub fn settings_changed(&self) {
        self.audience.settings_changed();
        let observed = consent_identity(&self.path);
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if state.observed == observed {
            return;
        }
        state.cancellation.cancel();
        state.cancellation = CancellationToken::new();
        state.pending.clear();
        state.sent_today = SentToday::default();
        state.observed = observed;
    }

    pub fn revoke_audience(&self) {
        self.audience.revoke();
    }

    pub async fn activity(&self) {
        self.audience.activity().await;
    }

    pub fn fail_usage(&self) {
        self.state.lock().unwrap_or_else(|p| p.into_inner()).failed[1] = true;
    }

    pub fn session_started(&self) {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if state.session_started
            || self.config.posthog.is_none()
            || !preferences::read(&self.path).is_ok_and(|s| s.usage_enabled && s.decision_made())
        {
            return;
        }
        state.session_started = true;
        drop(state);
        self.capture(Event::Product(ProductEvent::AppSessionStarted));
    }

    pub fn provider_ready(&self) {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        if state.provider_ready
            || self.config.posthog.is_none()
            || !preferences::read(&self.path).is_ok_and(|s| s.usage_enabled && s.decision_made())
        {
            return;
        }
        state.provider_ready = true;
        drop(state);
        self.capture(Event::Product(ProductEvent::ProviderReady));
    }

    /// Whether today's activity still has to be sent: its summary costs queries.
    pub fn daily_activity_due(&self) -> bool {
        self.configured(Channel::Daily)
            && preferences::read(&self.path).is_ok_and(|s| self.enabled(&s, Channel::Daily))
            && !self
                .state
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .sent_today
                .contains(DailyKey::Active, chrono::Utc::now().date_naive())
    }

    fn configured(&self, channel: Channel) -> bool {
        self.client.is_some()
            && match channel {
                Channel::Diagnostics => self.config.sentry.is_some(),
                Channel::Usage | Channel::Daily => self.config.posthog.is_some(),
            }
    }

    pub fn capture(&self, event: Event) {
        let channel = event.channel();
        if !self.configured(channel) {
            return;
        }
        // Hold one generation across the disk consent read and enqueue. A revoke/reset
        // cannot lend its fresh cancellation token to a previously observed identity.
        // A panic hook must never wait on this lock or recurse through tracing.
        let Ok(mut state) = self.state.try_lock() else {
            return;
        };
        let daily_key = event.daily_key();
        if daily_key.is_some_and(|key| {
            let today = chrono::Utc::now().date_naive();
            state.sent_today.contains(key, today)
        }) {
            return;
        }
        let index = channel.index();
        if state.minute.elapsed() >= Duration::from_secs(60) {
            state.minute = Instant::now();
            state.minute_counts = [0; Channel::COUNT];
        }
        if state.pending.len() >= 32
            || state.counts[index] >= channel.per_run()
            || state.minute_counts[index] >= channel.per_minute()
        {
            return;
        }
        let Ok(stored) = preferences::read(&self.path) else {
            return;
        };
        if !self.enabled(&stored, channel) {
            return;
        }
        let Some(identity) = stored.valid_id() else {
            return;
        };
        state.counts[index] += 1;
        state.minute_counts[index] += 1;
        // Only once accepted: a use the queue refused is sent by the next one.
        state.sent_today.keys.extend(daily_key);
        let cancellation = state.cancellation.clone();
        state.pending.push_back(Pending {
            event,
            identity: identity.into(),
            cancellation,
            created: Instant::now(),
        });
        drop(state);
        self.wake.notify_one();
    }

    fn enabled(&self, stored: &preferences::StoredPreferences, channel: Channel) -> bool {
        self.configured(channel)
            && stored.decision_made()
            && match channel {
                Channel::Diagnostics => stored.diagnostics_enabled,
                Channel::Usage => stored.usage_enabled,
                Channel::Daily => stored.feature_usage_allowed(),
            }
    }

    fn still_allowed(&self, pending: &Pending) -> bool {
        pending.created.elapsed() < Duration::from_secs(30)
            && !pending.cancellation.is_cancelled()
            && preferences::read(&self.path).is_ok_and(|stored| {
                self.enabled(&stored, pending.event.channel())
                    && stored.valid_id() == Some(pending.identity.as_str())
            })
    }

    async fn run(&self) {
        loop {
            self.wake.notified().await;
            loop {
                let next = self
                    .state
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .pending
                    .pop_front();
                let Some(pending) = next else {
                    break;
                };
                self.deliver(pending).await;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings_store::file::write_atomic;
    use crate::domain::telemetry::configuration::SentryTarget;
    use crate::shared::diagnostics::DiagnosticCategory;
    use axum::{routing::post, Router};

    #[test]
    fn snapshot_preserves_the_saved_decision_after_settings_are_repaired() {
        use axum::response::IntoResponse;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let runtime = Telemetry::with_client(
            Configuration {
                sentry: None,
                posthog: None,
                release: "test".into(),
            },
            path.clone(),
            None,
        );
        assert!(runtime.snapshot().unwrap().decision_version.is_none());

        let consent = r#"{"onboarding_step":"completed","telemetry":{"decision_version":1,"audience_enabled":false,"diagnostics_enabled":false,"usage_enabled":false}}"#;
        write_atomic(&path, consent).unwrap();
        assert_eq!(runtime.snapshot().unwrap().decision_version, Some(1));

        write_atomic(&path, "{").unwrap();
        let invalid = runtime.snapshot().err().expect("malformed document");
        assert_eq!(invalid.code(), "SETTINGS_INVALID");
        assert_eq!(invalid.into_response().status(), 400);
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        let unreadable = runtime.snapshot().err().expect("unreadable document");
        assert_eq!(unreadable.code(), "SETTINGS_READ_FAILED");
        assert_eq!(unreadable.into_response().status(), 422);

        std::fs::remove_dir(&path).unwrap();
        write_atomic(&path, consent).unwrap();
        let repaired = runtime.snapshot().unwrap();
        assert_eq!(repaired.decision_version, Some(1));
        assert!(
            !repaired.audience_enabled && !repaired.diagnostics_enabled && !repaired.usage_enabled
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), consent);
    }

    pub(super) async fn fixture(
        enabled: bool,
    ) -> (Arc<Telemetry>, Arc<Mutex<Vec<String>>>, tempfile::TempDir) {
        let requests = Arc::new(Mutex::new(Vec::new()));
        let count = requests.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap());
        let app = Router::new().route(
            "/",
            post(move |body: String| {
                let count = count.clone();
                async move {
                    count.lock().unwrap().push(body);
                    axum::http::StatusCode::SERVICE_UNAVAILABLE
                }
            }),
        );
        tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        write_atomic(
            &path,
            &serde_json::json!({"telemetry":{"diagnostics_enabled":enabled,"usage_enabled":enabled,
            "decision_version":1,"installation_id":uuid::Uuid::new_v4().to_string()}})
            .to_string(),
        )
        .unwrap();
        let runtime = Telemetry::new(
            Configuration {
                sentry: Some(SentryTarget {
                    endpoint: endpoint.parse().unwrap(),
                    key: "public".into(),
                }),
                posthog: Some((endpoint.parse().unwrap(), "key".into())),
                release: "cadencr@1".into(),
            },
            path,
        );
        (runtime, requests, dir)
    }

    pub(super) fn report() -> Event {
        Event::Diagnostic(DiagnosticReport {
            category: DiagnosticCategory::ReactBoundary,
            frames: vec![],
            build_id: None,
            tag: None,
        })
    }

    #[tokio::test]
    async fn opt_out_has_no_queue_or_requests_and_revoke_clears_pending() {
        let (runtime, requests, _dir) = fixture(false).await;
        runtime.capture(report());
        assert!(runtime.state.lock().unwrap().pending.is_empty());
        assert_eq!(requests.lock().unwrap().len(), 0);
        let (runtime, requests, _dir) = fixture(true).await;
        runtime.capture(report());
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        let cancellation = pending.cancellation.clone();
        runtime.clear();
        assert!(cancellation.is_cancelled());
        assert!(runtime.state.lock().unwrap().pending.is_empty());
        runtime.deliver(pending).await;
        assert_eq!(requests.lock().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn failure_is_reported_once_without_retries_or_sensitive_payloads() {
        let (runtime, requests, _dir) = fixture(true).await;
        runtime.capture(report());
        let next = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        runtime.deliver(next).await;
        assert_eq!(requests.lock().unwrap().len(), 1);
        assert!(matches!(
            runtime.snapshot().unwrap().diagnostics_status,
            DeliveryStatus::DeliveryFailed
        ));
        assert!(runtime.state.lock().unwrap().pending.is_empty());
    }
}
