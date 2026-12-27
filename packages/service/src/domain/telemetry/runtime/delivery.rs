use super::*;

impl Telemetry {
    pub(super) async fn deliver(&self, pending: Pending) {
        let delivered = self.send(&pending).await;
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        // Read under the lock its cancellation holds: `sent_today` then still
        // belongs to the choice this event was accepted under.
        if pending.cancellation.is_cancelled() {
            return;
        }
        // Fixed status is exposed to Settings. Never log transport errors or recurse.
        if let Some(delivered) = delivered {
            state.failed[pending.event.channel().destination()] = !delivered;
        }
        // Not a retry: the next use of the day is sent in its place.
        if let Some(key) = pending
            .event
            .daily_key()
            .filter(|_| delivered != Some(true))
        {
            state.sent_today.keys.remove(&key);
        }
    }

    /// Whether the destination accepted it; `None` when it was given up: expired,
    /// no longer allowed, or without a destination.
    async fn send(&self, pending: &Pending) -> Option<bool> {
        if !self.still_allowed(pending) {
            return None;
        }
        let client = self.client.as_ref()?;
        let request = match &pending.event {
            Event::Diagnostic(report) => {
                let target = self.config.sentry.as_ref()?;
                client
                    .post(target.endpoint.clone())
                    .header(
                        "X-Sentry-Auth",
                        format!("Sentry sentry_version=7,sentry_key={}", target.key),
                    )
                    .header("Content-Type", "application/x-sentry-envelope")
                    .body(payload::diagnostic(
                        report,
                        &pending.identity,
                        &self.config.release,
                    ))
            }
            Event::Product(event) => {
                let (endpoint, key) = self.config.posthog.as_ref()?;
                client.post(endpoint.clone()).json(&payload::product(
                    event,
                    &pending.identity,
                    &self.config.release,
                    key,
                ))
            }
        };
        let mut changes = tokio::time::interval(Duration::from_millis(100));
        let send = request.send();
        tokio::pin!(send);
        loop {
            tokio::select! {
                biased;
                _ = pending.cancellation.cancelled() => return None,
                _ = changes.tick() => { if !self.still_allowed(pending) { return None; } },
                response = &mut send => {
                    return Some(response.is_ok_and(|r| r.status().is_success()));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{fixture, report};
    use super::*;
    use crate::domain::settings_store::file::write_atomic;

    #[tokio::test]
    async fn renderer_wire_fixture_reaches_sentry_with_source_map_coordinates() {
        use crate::domain::telemetry::models::valid_report;
        use crate::shared::diagnostics::DiagnosticReport;
        // The Electron transport test produces this exact wire payload.
        let report: DiagnosticReport = serde_json::from_str(include_str!(
            "../../../../../desktop/src/shared/fixtures/renderer-diagnostic.json"
        ))
        .unwrap();
        assert!(valid_report(&report));
        let (mut runtime, requests, _dir) = fixture(true).await;
        Arc::get_mut(&mut runtime).unwrap().config.release = "cadencr@0.16.0".into();
        runtime.capture(Event::Diagnostic(report.clone()));
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        runtime.deliver(pending).await;
        let bodies = requests.lock().unwrap();
        assert_eq!(bodies.len(), 1);
        let lines: Vec<_> = bodies[0].lines().collect();
        let item: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        let event: serde_json::Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(item["length"], lines[2].len());
        assert_eq!(event["release"], "cadencr@0.16.0");
        assert_eq!(event["dist"], report.build_id.unwrap());
        assert_eq!(event["platform"], "javascript");
        assert_eq!(
            event["exception"]["values"][0]["stacktrace"]["frames"],
            serde_json::json!([
                {"filename":"app:///assets/index-BtoNKF7I.js", "abs_path":"app:///assets/index-BtoNKF7I.js",
                 "lineno":12,"colno":34,"in_app":true}
            ])
        );
        // ~/assets/index-BtoNKF7I.js is the uploader's release-file name.
        assert!(!bodies[0].contains("private"));
        for field in ["request", "breadcrumbs", "contexts", "extra"] {
            assert!(event.get(field).is_none());
        }
    }

    #[tokio::test]
    async fn capture_bounds_each_channel_per_minute_and_per_run() {
        for (diagnostics, per_minute, per_run) in [(true, 5, 20), (false, 30, 200)] {
            let (runtime, requests, _dir) = fixture(true).await;
            for already_accepted in (0..per_run).step_by(per_minute) {
                for _ in 0..per_minute + 1 {
                    runtime.capture(if diagnostics {
                        report()
                    } else {
                        Event::Product(ProductEvent::ProjectAdded)
                    });
                }
                let mut state = runtime.state.lock().unwrap();
                assert_eq!(
                    state.pending.len(),
                    per_minute.min(per_run - already_accepted)
                );
                state.pending.clear();
                state.minute = Instant::now() - Duration::from_secs(61);
            }
            runtime.capture(if diagnostics {
                report()
            } else {
                Event::Product(ProductEvent::ProjectAdded)
            });
            assert!(runtime.state.lock().unwrap().pending.is_empty());
            assert!(requests.lock().unwrap().is_empty());
        }
    }

    fn used(feature: TrackedFeature, source: FeatureSource) -> Event {
        Event::Product(ProductEvent::FeatureUsed(feature, source))
    }

    /// `fixture` stores the first version of the choice, made before feature uses.
    async fn feature_fixture() -> (Arc<Telemetry>, tempfile::TempDir) {
        let (runtime, _requests, dir) = fixture(true).await;
        save_version(&runtime, 2);
        (runtime, dir)
    }

    fn save_version(runtime: &Telemetry, version: u32) {
        let mut doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&runtime.path).unwrap()).unwrap();
        doc["telemetry"]["decision_version"] = version.into();
        write_atomic(&runtime.path, &doc.to_string()).unwrap();
        runtime.settings_changed();
    }

    fn pending(runtime: &Telemetry) -> usize {
        runtime.state.lock().unwrap().pending.len()
    }

    #[tokio::test]
    async fn a_feature_is_sent_once_per_day_and_source() {
        let (runtime, _dir) = feature_fixture().await;
        for _ in 0..3 {
            runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Desktop));
        }
        assert_eq!(pending(&runtime), 1);
        runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Remote));
        runtime.capture(used(TrackedFeature::GitPush, FeatureSource::Desktop));
        assert_eq!(pending(&runtime), 3);
        let yesterday = chrono::Utc::now().date_naive().pred_opt();
        runtime.state.lock().unwrap().sent_today.day = yesterday;
        runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Desktop));
        assert_eq!(pending(&runtime), 4);
        // Another identity or choice starts over.
        runtime.clear();
        runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Desktop));
        assert_eq!(pending(&runtime), 1);
    }

    #[tokio::test]
    async fn an_older_choice_does_not_cover_features_or_the_daily_summary() {
        let (runtime, _dir) = feature_fixture().await;
        assert!(runtime.daily_activity_due());
        save_version(&runtime, 1);
        assert!(!runtime.daily_activity_due());
        runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Desktop));
        assert_eq!(pending(&runtime), 0);
        runtime.capture(Event::Product(ProductEvent::ProjectAdded));
        assert_eq!(pending(&runtime), 1);
    }

    #[tokio::test]
    async fn turns_cannot_use_up_the_features_budget() {
        let (runtime, _dir) = feature_fixture().await;
        runtime.state.lock().unwrap().counts[Channel::Usage.index()] = Channel::Usage.per_run();
        runtime.capture(Event::Product(ProductEvent::ProjectAdded));
        assert_eq!(pending(&runtime), 0);
        runtime.capture(used(TrackedFeature::GitCommit, FeatureSource::Desktop));
        assert_eq!(pending(&runtime), 1);
    }

    #[tokio::test]
    async fn a_use_refused_or_not_delivered_leaves_the_day_open() {
        let (runtime, _dir) = feature_fixture().await;
        let event = || used(TrackedFeature::GitCommit, FeatureSource::Desktop);
        let channel = Channel::Daily.index();
        runtime.state.lock().unwrap().minute_counts[channel] = Channel::Daily.per_minute();
        runtime.capture(event());
        assert_eq!(pending(&runtime), 0);
        runtime.state.lock().unwrap().minute_counts[channel] = 0;
        runtime.capture(event());
        let refused = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        // The fixture's receiver answers 503.
        runtime.deliver(refused).await;
        assert_eq!(pending(&runtime), 0);
        runtime.capture(event());
        // Behind a slow network, the queue outlives what waits in it.
        let mut expired = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        expired.created = Instant::now() - Duration::from_secs(31);
        runtime.deliver(expired).await;
        runtime.capture(event());
        assert_eq!(pending(&runtime), 1);
    }

    #[tokio::test]
    async fn mixed_channels_share_one_bounded_queue() {
        let (runtime, _requests, _dir) = fixture(true).await;
        for _ in 0..5 {
            runtime.capture(report());
        }
        for _ in 0..30 {
            runtime.capture(Event::Product(ProductEvent::ProjectAdded));
        }
        assert_eq!(runtime.state.lock().unwrap().pending.len(), 32);
    }

    #[tokio::test]
    async fn predecision_activity_sends_only_audience_and_refusal_keeps_it_independent() {
        let (runtime, requests, _dir) = fixture(true).await;
        let identity = uuid::Uuid::new_v4().to_string();
        let mut document = serde_json::json!({"telemetry": {
            "diagnostics_enabled":true, "usage_enabled":true, "installation_id":identity
        }});
        write_atomic(&runtime.path, &document.to_string()).unwrap();
        runtime.settings_changed();
        let snapshot = runtime.snapshot().unwrap();
        assert!(snapshot.decision_version.is_none());
        assert!(matches!(snapshot.audience_status, DeliveryStatus::Ready));
        assert!(matches!(
            snapshot.diagnostics_status,
            DeliveryStatus::Disabled
        ));
        assert!(matches!(snapshot.usage_status, DeliveryStatus::Disabled));
        runtime.session_started();
        runtime.provider_ready();
        runtime.capture(report());
        runtime.capture(Event::Product(ProductEvent::FirstTurnCompleted));
        assert!(runtime.state.lock().unwrap().pending.is_empty());
        runtime.activity().await;
        tokio::time::timeout(Duration::from_secs(2), async {
            while requests.lock().unwrap().is_empty() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let body: serde_json::Value = serde_json::from_str(&requests.lock().unwrap()[0]).unwrap();
        assert_eq!(body["event"], "active_installation_monthly");
        assert_ne!(body["distinct_id"], identity);
        let stored = preferences::read(&runtime.path).unwrap();
        assert!(stored.decision_version.is_none());
        assert_eq!(stored.installation_id.as_deref(), Some(identity.as_str()));
        document["telemetry"]["diagnostics_enabled"] = false.into();
        document["telemetry"]["usage_enabled"] = false.into();
        document["telemetry"]["decision_version"] = 1.into();
        document["telemetry"]["audience_last_claimed_month"] =
            serde_json::to_value(stored.audience_last_claimed_month).unwrap();
        write_atomic(&runtime.path, &document.to_string()).unwrap();
        runtime.clear();
        let snapshot = runtime.snapshot().unwrap();
        assert!(snapshot.audience_enabled);
        assert!(matches!(
            snapshot.diagnostics_status,
            DeliveryStatus::Disabled
        ));
        assert!(matches!(snapshot.usage_status, DeliveryStatus::Disabled));
        runtime.activity().await;
        assert_eq!(requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn legacy_detailed_flags_send_nothing_until_explicit_decision_is_saved() {
        use crate::domain::telemetry::configuration::SentryTarget;
        use crate::domain::telemetry::models::TelemetryConsent;
        let path = preferences::path();
        write_atomic(
            &path,
            &serde_json::json!({"telemetry":{
                "diagnostics_enabled":true,"usage_enabled":true,
                "installation_id":uuid::Uuid::new_v4().to_string()
            }})
            .to_string(),
        )
        .unwrap();
        let runtime = Telemetry::new(
            Configuration {
                sentry: Some(SentryTarget {
                    endpoint: "https://example.com/envelope".parse().unwrap(),
                    key: "key".into(),
                }),
                posthog: Some(("https://example.com/i/v0/e/".parse().unwrap(), "key".into())),
                release: "test".into(),
            },
            path,
        );
        runtime.session_started();
        runtime.provider_ready();
        runtime.capture(report());
        assert!(runtime.state.lock().unwrap().pending.is_empty());
        assert!(!preferences::claim_first_turn().await.unwrap());
        assert!(matches!(
            runtime.snapshot().unwrap().diagnostics_status,
            DeliveryStatus::Disabled
        ));
        assert!(matches!(
            runtime.snapshot().unwrap().usage_status,
            DeliveryStatus::Disabled
        ));
        preferences::update(
            Some(TelemetryConsent {
                diagnostics_enabled: true,
                usage_enabled: true,
                audience_enabled: Some(false),
            }),
            false,
        )
        .await
        .unwrap();
        runtime.clear();
        runtime.session_started();
        runtime.provider_ready();
        runtime.capture(report());
        assert_eq!(runtime.state.lock().unwrap().pending.len(), 3);
        assert!(matches!(
            runtime.snapshot().unwrap().usage_status,
            DeliveryStatus::Ready
        ));
    }

    #[tokio::test]
    async fn reset_and_disk_revocation_never_send_old_identity_or_expired_events() {
        let (runtime, requests, _dir) = fixture(true).await;
        runtime.capture(report());
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        let old_identity = pending.identity.clone();
        runtime.clear();
        let new_identity = uuid::Uuid::new_v4().to_string();
        write_atomic(
            &runtime.path,
            &serde_json::json!({"telemetry":{
                "diagnostics_enabled":true,"usage_enabled":true,"decision_version":1,"installation_id":new_identity
            }})
            .to_string(),
        )
        .unwrap();
        runtime.clear();
        runtime.deliver(pending).await;
        assert!(requests.lock().unwrap().is_empty());
        runtime.capture(report());
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        runtime.deliver(pending).await;
        {
            let bodies = requests.lock().unwrap();
            assert_eq!(bodies.len(), 1);
            assert!(bodies[0].contains(&new_identity));
            assert!(!bodies[0].contains(&old_identity));
        }
        runtime.capture(report());
        let mut pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        pending.created = Instant::now() - Duration::from_secs(31);
        runtime.deliver(pending).await;
        assert_eq!(requests.lock().unwrap().len(), 1);
        runtime.capture(report());
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        write_atomic(&runtime.path, "{}").unwrap();
        runtime.deliver(pending).await;
        assert_eq!(requests.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn optional_transport_unavailable_never_breaks_application_or_queues() {
        let dir = tempfile::tempdir().unwrap();
        let runtime = Telemetry::with_client(
            Configuration {
                sentry: None,
                posthog: None,
                release: "cadencr@1".into(),
            },
            dir.path().join("settings.json"),
            None,
        );
        assert!(matches!(
            runtime.snapshot().unwrap().diagnostics_status,
            DeliveryStatus::DeliveryFailed
        ));
        runtime.capture(report());
        assert!(runtime.state.lock().unwrap().pending.is_empty());
    }

    #[tokio::test]
    async fn settings_watcher_ignores_unrelated_writes_but_cancels_revoked_epoch() {
        let (runtime, _requests, _dir) = fixture(true).await;
        runtime.capture(report());
        let token = runtime.state.lock().unwrap().pending[0]
            .cancellation
            .clone();
        let mut doc: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&runtime.path).unwrap()).unwrap();
        doc["theme_current"] = serde_json::json!("unrelated");
        write_atomic(&runtime.path, &doc.to_string()).unwrap();
        runtime.settings_changed();
        assert!(!token.is_cancelled());
        assert_eq!(runtime.state.lock().unwrap().pending.len(), 1);
        doc["telemetry"]["diagnostics_enabled"] = serde_json::json!(false);
        write_atomic(&runtime.path, &doc.to_string()).unwrap();
        runtime.settings_changed();
        assert!(token.is_cancelled());
        assert!(runtime.state.lock().unwrap().pending.is_empty());
    }

    #[tokio::test]
    async fn revocation_cancels_in_flight_wait_without_retrying() {
        use tokio::io::AsyncReadExt;
        let (mut runtime, _requests, _dir) = fixture(true).await;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/", listener.local_addr().unwrap())
            .parse()
            .unwrap();
        Arc::get_mut(&mut runtime)
            .unwrap()
            .config
            .sentry
            .as_mut()
            .unwrap()
            .endpoint = endpoint;
        let (started, received) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut buffer = [0u8; 4096];
            assert!(socket.read(&mut buffer).await.unwrap() > 0);
            started.send(()).unwrap();
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        runtime.capture(report());
        let pending = runtime.state.lock().unwrap().pending.pop_front().unwrap();
        let sending = runtime.clone();
        let task = tokio::spawn(async move {
            sending.deliver(pending).await;
        });
        tokio::time::timeout(Duration::from_secs(1), received)
            .await
            .unwrap()
            .unwrap();
        runtime.clear();
        tokio::time::timeout(Duration::from_millis(200), task)
            .await
            .unwrap()
            .unwrap();
        assert!(runtime.state.lock().unwrap().pending.is_empty());
    }
}
