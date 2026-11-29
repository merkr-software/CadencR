use serde_json::{json, Value};

use super::models::{DiagnosticReport, ProductEvent};

pub(super) fn product(
    event: ProductEvent,
    installation_id: &str,
    release: &str,
    key: &str,
) -> Value {
    let mut properties = json!({
        "$process_person_profile": false, "$geoip_disable": true, "$ip": "0.0.0.0",
        "release": release, "os": os(), "arch":std::env::consts::ARCH, "process": "service", "schema_version": 1,
    });
    if let ProductEvent::TurnCompleted(summary) = event {
        properties["outcome"] = json!(summary.outcome);
        properties["provider"] = json!(summary.provider);
        properties["duration_bucket"] = json!(summary.duration_bucket);
        properties["actor"] = json!(summary.actor);
    }
    json!({"api_key": key, "event": event.name(), "distinct_id": installation_id,
        "timestamp": chrono::Utc::now().to_rfc3339(), "properties": properties})
}

/// One fresh, unpersisted event identifier; never use the telemetry installation identity.
pub(super) fn audience(key: &str) -> Value {
    json!({
        "api_key": key,
        "event": "active_installation_monthly",
        "distinct_id": uuid::Uuid::new_v4().to_string(),
        "properties": {"$process_person_profile":false,"$geoip_disable":true,"$ip":"0.0.0.0"}
    })
}

pub(super) fn diagnostic(
    report: &DiagnosticReport,
    installation_id: &str,
    release: &str,
) -> String {
    let category = serde_json::to_value(report.category).expect("fixed enum serializes");
    let process = report.category.process();
    let frames: Vec<Value> = report
        .frames
        .iter()
        .map(|frame| {
            let filename = if process == "service" {
                frame.filename.clone()
            } else {
                format!("app:///{}", frame.filename)
            };
            json!({"filename": filename, "abs_path": filename, "lineno":frame.lineno,
            "colno":frame.colno, "in_app":true})
        })
        .collect();
    let mut exception = json!({"type":category,"value":"Cadencr diagnostic"});
    if !frames.is_empty() {
        exception["stacktrace"] = json!({"frames":frames});
    }
    // Service frames carry no function name for Sentry to group on. Group by the
    // origin file, not its line, so an edit above the site does not split the issue.
    let mut fingerprint = json!(["{{ default }}", category]);
    if let (Some(origin), "service") = (report.frames.last(), process) {
        fingerprint
            .as_array_mut()
            .expect("literal array")
            .push(json!(origin.filename));
    }
    let mut tags =
        json!({"process":process,"os":os(),"arch":std::env::consts::ARCH,"schema_version":"1"});
    if let Some(subcommand) = report.git_subcommand {
        tags["git_subcommand"] = json!(subcommand.as_str());
    }
    let event_id = uuid::Uuid::new_v4().simple().to_string();
    let event = json!({
        "event_id":event_id, "timestamp": chrono::Utc::now().to_rfc3339(),
        "level":"error", "platform": if process == "service" {"native"} else {"javascript"},
        "release":release, "dist":report.build_id,
        "user":{"id":installation_id,"ip_address":"0.0.0.0"},
        "tags":tags,
        "fingerprint":fingerprint,
        "exception":{"values":[exception]},
    });
    format!(
        "{}\n{}\n{}\n",
        json!({"event_id":event_id}),
        json!({"type":"event","length":event.to_string().len()}),
        event
    )
}

fn os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "other"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::telemetry::models::{
        DiagnosticCategory, DiagnosticFrame, TurnOutcome, TurnSummary,
    };

    #[test]
    fn minimal_protocols_include_no_ambient_metadata() {
        let value = product(
            ProductEvent::TurnCompleted(TurnSummary::new(
                TurnOutcome::Completed,
                "secret-custom-provider",
                12,
            )),
            "id",
            "cadencr@1",
            "key",
        );
        assert_eq!(value["properties"]["provider"], "custom");
        assert_eq!(value["properties"]["duration_bucket"], "under_one_minute");
        assert!(!value.to_string().contains("secret-custom-provider"));
        assert_eq!(value["distinct_id"], "id");
        assert_eq!(value["properties"]["$process_person_profile"], false);
        assert_eq!(value["properties"]["$geoip_disable"], true);
        let report = DiagnosticReport {
            category: DiagnosticCategory::ReactBoundary,
            build_id: Some("build".into()),
            git_subcommand: None,
            frames: vec![
                DiagnosticFrame {
                    filename: "assets/index-abc.js".into(),
                    lineno: 2,
                    colno: 3,
                },
                DiagnosticFrame {
                    filename: "assets/index-def.js".into(),
                    lineno: 4,
                    colno: 5,
                },
            ],
        };
        let envelope = diagnostic(&report, "id", "cadencr@1");
        let lines: Vec<_> = envelope.lines().collect();
        let item: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(item["length"], lines[2].len());
        let event: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(event["dist"], "build");
        assert_eq!(
            event["exception"]["values"][0],
            json!({
                "type":"react_boundary", "value":"Cadencr diagnostic",
                "stacktrace":{"frames":[
                    {"filename":"app:///assets/index-abc.js", "abs_path":"app:///assets/index-abc.js",
                        "lineno":2, "colno":3, "in_app":true},
                    {"filename":"app:///assets/index-def.js", "abs_path":"app:///assets/index-def.js",
                        "lineno":4, "colno":5, "in_app":true}
                ]}
            })
        );
        assert_private_context_absent(&event);
    }

    #[test]
    fn diagnostic_without_trusted_frames_omits_stacktrace_and_sensitive_context() {
        let report = DiagnosticReport {
            category: DiagnosticCategory::RendererUnhandledError,
            build_id: None,
            frames: vec![],
            git_subcommand: None,
        };
        let envelope = diagnostic(&report, "id", "cadencr@1");
        let lines: Vec<_> = envelope.lines().collect();
        let item: Value = serde_json::from_str(lines[1]).unwrap();
        assert_eq!(item["length"], lines[2].len());
        let event: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(
            event["exception"]["values"],
            json!([{"type":"renderer_unhandled_error", "value":"Cadencr diagnostic"}])
        );
        assert!(event["exception"]["values"][0].get("stacktrace").is_none());
        assert_private_context_absent(&event);
    }

    #[test]
    fn service_failures_send_their_curated_source_site_and_group_by_it() {
        for category in [
            DiagnosticCategory::ServiceInternal,
            DiagnosticCategory::ServicePanic,
        ] {
            let report = DiagnosticReport {
                category,
                build_id: None,
                frames: vec![DiagnosticFrame {
                    filename: "src/main.rs".into(),
                    lineno: 12,
                    colno: 4,
                }],
                git_subcommand: None,
            };
            let event = event_of(&report);
            assert_eq!(event["platform"], "native");
            assert!(event["dist"].is_null());
            let category = serde_json::to_value(category).unwrap();
            assert_eq!(
                event["fingerprint"],
                json!(["{{ default }}", category, "src/main.rs"])
            );
            let exception = &event["exception"]["values"][0];
            assert_eq!(exception["value"], "Cadencr diagnostic");
            assert_eq!(
                exception["stacktrace"]["frames"][0]["filename"],
                "src/main.rs"
            );
            assert_private_context_absent(&event);
        }
        let report = DiagnosticReport {
            category: DiagnosticCategory::ServiceGit,
            build_id: None,
            frames: vec![],
            git_subcommand: None,
        };
        let event = event_of(&report);
        assert_eq!(
            event["fingerprint"],
            json!(["{{ default }}", "service_git"])
        );
        assert!(event["exception"]["values"][0].get("stacktrace").is_none());
        assert!(event["tags"].get("git_subcommand").is_none());
    }

    fn event_of(report: &DiagnosticReport) -> Value {
        event_in(&diagnostic(report, "id", "cadencr@1"))
    }

    /// The event line of an envelope.
    fn event_in(envelope: &str) -> Value {
        serde_json::from_str(envelope.lines().nth(2).unwrap()).unwrap()
    }

    /// The curated subcommand is a tag; the Git arguments it came from are not
    /// anywhere in the event.
    #[test]
    fn a_git_failure_is_tagged_with_its_curated_subcommand_only() {
        use crate::domain::telemetry::GitSubcommand;
        let args = [
            "-C",
            "/Users/private/repo",
            "worktree",
            "add",
            "secret-branch",
        ];
        let report = DiagnosticReport {
            category: DiagnosticCategory::ServiceGit,
            build_id: None,
            frames: vec![DiagnosticFrame {
                filename: "src/domain/git/commands/worktree.rs".into(),
                lineno: 42,
                colno: 9,
            }],
            git_subcommand: Some(GitSubcommand::of(&args)),
        };
        let envelope = diagnostic(&report, "id", "cadencr@1");
        let event = event_in(&envelope);
        assert_eq!(event["tags"]["git_subcommand"], "worktree");
        assert_eq!(event["tags"]["process"], "service");
        assert_eq!(
            event["fingerprint"],
            json!([
                "{{ default }}",
                "service_git",
                "src/domain/git/commands/worktree.rs"
            ])
        );
        for private in ["private", "secret-branch"] {
            assert!(!envelope.contains(private), "{private}");
        }
        assert_private_context_absent(&event);

        let unlisted = DiagnosticReport {
            git_subcommand: Some(GitSubcommand::of(&["my-alias"])),
            ..report
        };
        assert_eq!(event_of(&unlisted)["tags"]["git_subcommand"], "other");
    }

    fn assert_private_context_absent(event: &Value) {
        for key in [
            "request",
            "breadcrumbs",
            "contexts",
            "server_name",
            "environment",
            "extra",
        ] {
            assert!(event.get(key).is_none());
        }
    }
}
