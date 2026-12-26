//! The merge rule and the reconcile decision, without I/O.
//!
//! A record wins over another when it is later: `(changed_at, changed_by,
//! node_id)` compared as text (stamps are stored in one RFC 3339 spelling,
//! which sorts in time order). Every machine applies the same rule, so they
//! converge whatever the order of syncs. A record stamped ahead of this clock
//! is kept as sent: a change made here afterwards is stamped after it
//! ([`change_stamp`]), so the change made last still wins.

use axum::http::StatusCode;
use chrono::{DateTime, Datelike, Utc};

use super::super::revocations::{stamp, stamp_after};
use super::super::wire::ProjectPinRecord;
use crate::domain::mesh::placement::is_preferred_machine_value;
use crate::domain::projects::remote_identity;
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// The stamp of a value this machine held before any record existed for its
/// repository (a pin set before the mesh shared pins): any change made since
/// outranks it.
pub const HELD_BEFORE: &str = "1970-01-01T00:00:00.000Z";

fn order(record: &ProjectPinRecord) -> (&str, &str, &str) {
    (&record.changed_at, &record.changed_by, &record.node_id)
}

/// Whether `candidate` replaces `held`.
pub fn wins(candidate: &ProjectPinRecord, held: Option<&ProjectPinRecord>) -> bool {
    held.is_none_or(|held| order(candidate) > order(held))
}

/// The stamp of a change made here now: after the record it replaces even
/// when this clock runs behind the machine that wrote it.
pub fn change_stamp(
    now: DateTime<Utc>,
    held: Option<&ProjectPinRecord>,
) -> Result<String, AppError> {
    match held {
        Some(held) => stamp_after(&held.changed_at, now),
        None => Ok(stamp(now)),
    }
}

/// A record as a peer sent it, checked and in this machine's spelling.
pub fn checked(record: &ProjectPinRecord) -> Result<ProjectPinRecord, AppError> {
    let identity = remote_identity::parse_identity(&record.origin)
        .map_err(|why| invalid(&record.origin, &why))?;
    if !is_preferred_machine_value(&record.node_id) {
        return Err(invalid(&record.origin, "its machine is not a node id"));
    }
    if !is_canonical_uuid(&record.changed_by) {
        return Err(invalid(&record.origin, "its author is not a node id"));
    }
    let at = DateTime::parse_from_rfc3339(&record.changed_at)
        .map_err(|_| invalid(&record.origin, "its timestamp is not RFC 3339"))?
        .with_timezone(&Utc);
    // Stamps compare as text: one past year 9000 could leave no room for a
    // later change to be stamped after it.
    if at.year() >= 9000 {
        return Err(invalid(&record.origin, "its timestamp is out of range"));
    }
    Ok(ProjectPinRecord {
        origin: identity.lookup_key(),
        node_id: record.node_id.clone(),
        changed_at: stamp(at),
        changed_by: record.changed_by.clone(),
    })
}

fn invalid(origin: &str, why: &str) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_INVALID_PROJECT_PIN",
        format!("A preferred machine received for {origin} was left out: {why}"),
    )
}

/// What one settings file of local projects needs to agree with the mesh.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// Already in line: record `baseline` (when it changed).
    Settle(String),
    /// Changed elsewhere: write this value to the settings file.
    Adopt(String),
    /// Changed here: store this record and take its value.
    Publish(ProjectPinRecord),
}

/// What this machine knows about one settings file of local projects.
pub struct Facts<'a> {
    pub origin: &'a str,
    /// The settings file's value; empty for none.
    pub local: &'a str,
    /// The value last brought in line, for this origin; `None` when never.
    pub baseline: Option<&'a str>,
    pub record: Option<&'a ProjectPinRecord>,
    /// The file was just written here (UI, MCP, the settings editor): a
    /// project never brought in line yet publishes it as a change.
    pub changed_here: bool,
    pub self_id: &'a str,
    pub now: DateTime<Utc>,
}

pub fn decide(facts: &Facts<'_>) -> Result<Step, AppError> {
    let record_value = facts.record.map(|r| r.node_id.as_str());
    let publish = |changed_at: String| {
        Step::Publish(ProjectPinRecord {
            origin: facts.origin.to_string(),
            node_id: facts.local.to_string(),
            changed_at,
            changed_by: facts.self_id.to_string(),
        })
    };
    let in_line = record_value.is_none_or(|value| value == facts.local);
    Ok(match facts.baseline {
        // Changed here since it was last in line.
        Some(baseline) if baseline != facts.local => {
            publish(change_stamp(facts.now, facts.record)?)
        }
        Some(_) if in_line => Step::Settle(facts.local.to_string()),
        // Changed elsewhere.
        Some(_) => Step::Adopt(record_value.unwrap_or_default().to_string()),
        // First seen (added, cloned, or pinned before pins were shared).
        None if facts.changed_here && !(in_line && facts.record.is_some()) => {
            publish(change_stamp(facts.now, facts.record)?)
        }
        // The record wins over what the project brought (a clone's portable
        // settings, a stale settings file).
        None if facts.record.is_some() && !in_line => {
            Step::Adopt(record_value.unwrap_or_default().to_string())
        }
        None if facts.record.is_some() || facts.local.is_empty() => {
            Step::Settle(facts.local.to_string())
        }
        // No record yet: the pin it holds counts as the oldest change.
        None => publish(HELD_BEFORE.to_string()),
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub const A: &str = "0a7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    pub const B: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    const ORIGIN: &str = "github.com/acme/tool";

    pub fn record(node_id: &str, changed_at: &str, changed_by: &str) -> ProjectPinRecord {
        ProjectPinRecord {
            origin: ORIGIN.into(),
            node_id: node_id.into(),
            changed_at: changed_at.into(),
            changed_by: changed_by.into(),
        }
    }

    fn now() -> DateTime<Utc> {
        DateTime::parse_from_rfc3339("2026-12-12T10:00:00.000Z")
            .unwrap()
            .with_timezone(&Utc)
    }

    fn facts<'a>(
        local: &'a str,
        baseline: Option<&'a str>,
        held: Option<&'a ProjectPinRecord>,
    ) -> Facts<'a> {
        Facts {
            origin: ORIGIN,
            local,
            baseline,
            record: held,
            changed_here: false,
            self_id: A,
            now: now(),
        }
    }

    fn decide_for(local: &str, baseline: Option<&str>, held: Option<&ProjectPinRecord>) -> Step {
        decide(&facts(local, baseline, held)).unwrap()
    }

    #[test]
    fn the_latest_change_wins_and_a_tie_is_broken_the_same_everywhere() {
        let early = record(A, "2026-12-12T09:00:00.000Z", A);
        let late = record("", "2026-12-12T09:00:01.000Z", B);
        assert!(wins(&late, Some(&early)));
        assert!(!wins(&early, Some(&late)));
        assert!(wins(&early, None));
        let by_a = record(B, "2026-12-12T09:00:00.000Z", A);
        let by_b = record(A, "2026-12-12T09:00:00.000Z", B);
        assert!(wins(&by_b, Some(&by_a)) && !wins(&by_a, Some(&by_b)));
        assert!(
            !wins(&early, Some(&early)),
            "the same record changes nothing"
        );
    }

    #[test]
    fn a_change_here_is_stamped_after_the_record_it_replaces() {
        assert_eq!(
            change_stamp(now(), None).unwrap(),
            "2026-12-12T10:00:00.000Z"
        );
        // Stamped by a machine whose clock runs ten minutes ahead.
        let ahead = record(B, "2026-12-12T10:10:00.000Z", B);
        assert_eq!(
            change_stamp(now(), Some(&ahead)).unwrap(),
            "2026-12-12T10:10:00.001Z"
        );
        let unreadable = record(B, "yesterday", B);
        assert!(change_stamp(now(), Some(&unreadable)).is_err());
    }

    #[test]
    fn a_received_record_is_checked_and_respelled_and_one_ahead_is_kept() {
        let sent = ProjectPinRecord {
            origin: "github.com/Acme/Tool".into(),
            ..record(B, "2026-12-12T11:00:00+01:00", A)
        };
        let kept = checked(&sent).unwrap();
        assert_eq!(kept.origin, "github.com/acme/tool");
        assert_eq!(kept.changed_at, "2026-12-12T10:00:00.000Z");
        let ahead = record(B, "2027-01-01T00:00:00.000Z", A);
        assert_eq!(checked(&ahead).unwrap(), ahead);
        for bad in [
            ProjectPinRecord {
                origin: "https://github.com/acme/tool".into(),
                ..record(B, "2026-12-12T10:00:00.000Z", A)
            },
            record("Studio", "2026-12-12T10:00:00.000Z", A),
            record(B, "yesterday", A),
            record(B, "9999-12-31T23:59:59.999Z", A),
            record(B, "2026-12-12T10:00:00.000Z", "a"),
        ] {
            assert_eq!(
                checked(&bad).unwrap_err().code(),
                "MESH_INVALID_PROJECT_PIN",
                "{bad:?}"
            );
        }
    }

    #[test]
    fn a_value_changed_here_is_published_now() {
        let held = record(B, "2026-12-12T09:00:00.000Z", B);
        assert_eq!(
            decide_for("", Some(B), Some(&held)),
            Step::Publish(record("", "2026-12-12T10:00:00.000Z", A))
        );
    }

    #[test]
    fn a_value_changed_elsewhere_is_adopted() {
        let held = record(B, "2026-12-12T09:00:00.000Z", B);
        assert_eq!(decide_for("", Some(""), Some(&held)), Step::Adopt(B.into()));
        assert_eq!(decide_for(B, Some(B), Some(&held)), Step::Settle(B.into()));
        assert_eq!(decide_for("", Some(""), None), Step::Settle(String::new()));
    }

    #[test]
    fn a_project_seen_first_takes_any_record_over_what_it_brought() {
        // A clone's portable settings, or a stale settings file; even against
        // a pin held before pins were shared.
        for stamp in ["2026-12-12T09:00:00.000Z", HELD_BEFORE] {
            let held = record(B, stamp, "00000000-0000-4000-8000-000000000000");
            assert_eq!(decide_for(A, None, Some(&held)), Step::Adopt(B.into()));
            assert_eq!(decide_for("", None, Some(&held)), Step::Adopt(B.into()));
            assert_eq!(decide_for(B, None, Some(&held)), Step::Settle(B.into()));
        }
        let cleared = record("", "2026-12-12T09:00:00.000Z", B);
        assert_eq!(
            decide_for(A, None, Some(&cleared)),
            Step::Adopt(String::new())
        );
    }

    #[test]
    fn a_change_made_here_before_the_first_reconcile_is_stamped_now() {
        let held = record(B, "2026-12-12T09:00:00.000Z", B);
        let changed = |local| {
            decide(&Facts {
                changed_here: true,
                ..facts(local, None, Some(&held))
            })
            .unwrap()
        };
        assert_eq!(
            changed(A),
            Step::Publish(record(A, "2026-12-12T10:00:00.000Z", A))
        );
        assert_eq!(changed(B), Step::Settle(B.into()));
    }

    #[test]
    fn a_pin_held_before_pins_were_shared_is_the_oldest_change() {
        assert_eq!(
            decide_for(B, None, None),
            Step::Publish(record(B, HELD_BEFORE, A))
        );
        assert_eq!(decide_for("", None, None), Step::Settle(String::new()));
    }
}
