//! Usage limits of a provider account: how full each window is and when it
//! resets. A quota belongs to the account a profile signs in with, never to a
//! conversation, so every conversation on that profile shares one reading.

use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::json;

mod wire;

use super::error::RuntimeError;
use super::event_types::{RuntimeEvent, RuntimeEventKind, RuntimeEventMetadata};

/// Below this share used, an earlier refusal was lifted before the reset.
const STILL_FULL_PERCENT: f64 = 90.0;
/// How far apart two reports of one reset can be: some come rounded.
const SAME_RESET_SECONDS: u64 = 60;

/// One limit window, such as "5 hours" or "weekly, for one model group".
#[derive(
    Debug, Clone, Default, PartialEq, Serialize, Deserialize, utoipa::ToSchema, bon::Builder,
)]
pub struct QuotaWindow {
    /// Stable within the account: a live update names the window it changes.
    #[builder(start_fn, into)]
    pub id: String,
    /// The models the window covers, in the provider's words; `None` for all.
    pub scope: Option<String>,
    /// What the ids of the models behind `scope` contain, such as `opus`.
    /// Empty when unknown: the window then never speaks for a conversation.
    #[serde(default)]
    #[builder(default)]
    pub model_keys: Vec<String>,
    /// Length of the window. The interface names it from this, not from its
    /// position: one provider's first window is another's weekly one.
    pub duration_minutes: Option<u32>,
    /// Share used, 0 to 100. `None` when the provider did not report it, which
    /// is not the same as nothing used.
    pub used_percent: Option<f64>,
    /// Unix seconds.
    pub resets_at: Option<i64>,
    /// The provider refuses work counted in this window until it resets.
    #[serde(default)]
    #[builder(default)]
    pub reached: bool,
}

/// Paid usage beyond the windows, in the provider's own unit.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct QuotaCredits {
    /// Work goes on with these credits once a window is full.
    pub available: bool,
    #[serde(default)]
    pub unlimited: bool,
    #[serde(default)]
    pub balance: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, utoipa::ToSchema)]
pub struct QuotaSnapshot {
    #[serde(default)]
    pub plan: Option<String>,
    pub windows: Vec<QuotaWindow>,
    #[serde(default)]
    pub credits: Option<QuotaCredits>,
}

/// Why an account has no quota to show.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, utoipa::ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum QuotaUnavailable {
    /// The provider offers no way to read it (or its plugin predates quotas).
    NotSupported,
    /// The provider can report quotas, but this account has none: billed per
    /// token, or signed in through another service.
    NotApplicable,
}

#[derive(Debug, Clone, PartialEq)]
pub enum QuotaReading {
    Available(QuotaSnapshot),
    Unavailable(QuotaUnavailable),
}

impl QuotaSnapshot {
    /// Apply a live update, which only names what changed: a field it leaves
    /// out keeps its last known value, and so does a window it does not list.
    pub fn merge(&mut self, update: &QuotaSnapshot) {
        for window in &update.windows {
            match self.windows.iter_mut().find(|known| known.id == window.id) {
                Some(known) => known.merge(window),
                None => self.windows.push(window.clone()),
            }
        }
        if update.plan.is_some() {
            self.plan.clone_from(&update.plan);
        }
        if update.credits.is_some() {
            self.credits.clone_from(&update.credits);
        }
    }

    /// Carry over the refusals `known` heard of live: a provider can refuse
    /// work a little before its own figures say the window is full.
    pub fn keep_refusals(&mut self, known: &QuotaSnapshot) {
        for window in &mut self.windows {
            let refused = known
                .windows
                .iter()
                .any(|known| known.reached && known.id == window.id && known.same_period(window));
            window.reached |= refused
                && window
                    .used_percent
                    .is_none_or(|used| used >= STILL_FULL_PERCENT);
        }
    }

    /// When `model` can work again: the last reset among its full windows
    /// (work stays refused until each of them resets), or `None` while none
    /// of them is full, credits take over, or the reset is unknown.
    pub fn blocked_until(&self, now: i64, model: Option<&str>) -> Option<i64> {
        let credits = self.credits.as_ref();
        if credits.is_some_and(|credits| credits.available || credits.unlimited) {
            return None;
        }
        self.last_full_reset(now, |window| window.applies_to(model))
    }

    /// When work the provider just refused over a limit can resume. Unlike
    /// [`Self::blocked_until`], credits did not help, and once none of the
    /// model's own windows explains the refusal, one whose models are unknown
    /// does.
    pub fn refused_until(&self, now: i64, model: Option<&str>) -> Option<i64> {
        self.last_full_reset(now, |window| window.applies_to(model))
            .or_else(|| {
                self.last_full_reset(now, |window| {
                    model.is_none() || window.model_keys.is_empty()
                })
            })
    }

    fn last_full_reset(&self, now: i64, counts: impl Fn(&QuotaWindow) -> bool) -> Option<i64> {
        self.windows
            .iter()
            .filter(|window| window.reached && counts(window))
            .filter_map(|window| window.resets_at)
            .filter(|resets_at| *resets_at > now)
            .max()
    }
}

impl QuotaWindow {
    /// Whether work on `model` counts in this window.
    pub fn applies_to(&self, model: Option<&str>) -> bool {
        if self.scope.is_none() {
            return true;
        }
        let Some(model) = model.map(str::to_lowercase) else {
            return false;
        };
        self.model_keys
            .iter()
            .any(|key| model.contains(&key.to_lowercase()))
    }

    fn same_period(&self, other: &QuotaWindow) -> bool {
        self.resets_at
            .zip(other.resets_at)
            .is_some_and(|(a, b)| a.abs_diff(b) <= SAME_RESET_SECONDS)
    }

    fn merge(&mut self, update: &QuotaWindow) {
        if update.scope.is_some() {
            self.scope.clone_from(&update.scope);
        }
        if !update.model_keys.is_empty() {
            self.model_keys.clone_from(&update.model_keys);
        }
        self.duration_minutes = update.duration_minutes.or(self.duration_minutes);
        self.used_percent = update.used_percent.or(self.used_percent);
        self.resets_at = update.resets_at.or(self.resets_at);
        self.reached = update.reached;
    }
}

/// Implemented by an adapter whose provider exposes its limits.
#[async_trait]
pub trait QuotaSource: Send + Sync {
    /// Read the limits of the account behind `profile` (the active one when
    /// omitted), without sending a prompt or spending a token.
    async fn read_quota(&self, profile: Option<&str>) -> Result<QuotaReading, RuntimeError>;

    /// Provider error `code` can mean a usage limit. The host then reads the
    /// limits again: only a full window tells one from a passing refusal.
    fn may_be_limit_error(&self, _code: &str) -> bool {
        false
    }
}

impl RuntimeEvent {
    /// The account's limits changed. Never part of the transcript.
    pub fn quota_updated_event(session_id: Option<String>, update: QuotaSnapshot) -> Self {
        Self::new(
            RuntimeEventMetadata {
                session_id,
                raw: json!({ "type": "quota_updated" }),
                ..RuntimeEventMetadata::default()
            },
            RuntimeEventKind::QuotaUpdated(Arc::new(update)),
        )
    }

    pub fn quota_update(&self) -> Option<&QuotaSnapshot> {
        match &self.kind {
            RuntimeEventKind::QuotaUpdated(update) => Some(update),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(id: &str, used: f64, resets_at: i64) -> QuotaWindow {
        QuotaWindow::builder(id)
            .duration_minutes(300)
            .used_percent(used)
            .resets_at(resets_at)
            .reached(used >= 100.0)
            .build()
    }

    #[test]
    fn a_sparse_update_keeps_what_it_does_not_name() {
        let mut snapshot = QuotaSnapshot {
            plan: Some("pro".into()),
            windows: vec![window("short", 40.0, 100), window("long", 10.0, 900)],
            credits: Some(QuotaCredits::default()),
        };
        snapshot.merge(&QuotaSnapshot {
            windows: vec![QuotaWindow::builder("short").used_percent(55.0).build()],
            ..Default::default()
        });
        assert_eq!(snapshot.windows[0].used_percent, Some(55.0));
        assert_eq!(snapshot.windows[0].resets_at, Some(100));
        assert_eq!(snapshot.windows[1], window("long", 10.0, 900));
        assert_eq!(snapshot.plan.as_deref(), Some("pro"));
        assert!(snapshot.credits.is_some());
    }

    #[test]
    fn an_update_can_add_a_window_and_free_a_full_one() {
        let mut snapshot = QuotaSnapshot {
            windows: vec![window("short", 100.0, 100)],
            ..Default::default()
        };
        snapshot.merge(&QuotaSnapshot {
            windows: vec![window("short", 0.0, 400), window("long", 3.0, 900)],
            ..Default::default()
        });
        assert!(!snapshot.windows[0].reached);
        assert_eq!(snapshot.windows.len(), 2);
    }

    #[test]
    fn work_resumes_once_the_last_full_window_resets() {
        let mut snapshot = QuotaSnapshot {
            windows: vec![window("short", 100.0, 100), window("long", 100.0, 900)],
            ..Default::default()
        };
        assert_eq!(snapshot.blocked_until(50, None), Some(900));
        assert_eq!(
            snapshot.blocked_until(900, None),
            None,
            "every reset is past"
        );
        snapshot.credits = Some(QuotaCredits {
            available: true,
            ..Default::default()
        });
        assert_eq!(snapshot.blocked_until(50, None), None, "credits take over");
        assert_eq!(
            snapshot.refused_until(50, None),
            Some(900),
            "refused anyway"
        );
    }

    #[test]
    fn a_window_for_some_models_blocks_only_them() {
        let mut scoped = window("long:opus", 100.0, 900);
        scoped.scope = Some("Opus".into());
        scoped.model_keys = vec!["Opus".into()];
        let snapshot = QuotaSnapshot {
            windows: vec![window("short", 20.0, 100), scoped],
            ..Default::default()
        };
        assert_eq!(snapshot.blocked_until(50, None), None);
        assert_eq!(snapshot.blocked_until(50, Some("sonnet")), None);
        assert_eq!(snapshot.blocked_until(50, Some("claude-opus-5")), Some(900));
        assert_eq!(snapshot.refused_until(50, Some("sonnet")), None);
        assert_eq!(snapshot.refused_until(50, None), Some(900));
        let mut unnamed = snapshot;
        unnamed.windows[1].model_keys.clear();
        assert_eq!(unnamed.refused_until(50, Some("sonnet")), Some(900));
    }

    #[test]
    fn a_whole_reading_keeps_a_refusal_until_the_window_empties_or_resets() {
        let mut refused = window("short", 99.4, 1_000);
        refused.reached = true;
        let known = QuotaSnapshot {
            windows: vec![refused],
            ..Default::default()
        };
        for (used, resets_at, reached) in [
            (99.4, 1_001, true),
            (20.0, 1_000, false),
            (99.4, 19_000, false),
        ] {
            let mut whole = QuotaSnapshot {
                windows: vec![window("short", used, resets_at)],
                ..Default::default()
            };
            whole.keep_refusals(&known);
            assert_eq!(whole.windows[0].reached, reached, "{used} {resets_at}");
        }
    }

    #[test]
    fn an_unreported_share_is_not_zero() {
        let read: QuotaWindow = serde_json::from_value(json!({ "id": "weekly" })).unwrap();
        assert_eq!(read.used_percent, None);
        assert_eq!(
            serde_json::to_value(&read).unwrap()["used_percent"],
            json!(null)
        );
    }

    #[test]
    fn a_quota_event_stays_out_of_the_transcript() {
        let event = RuntimeEvent::quota_updated_event(Some("s".into()), QuotaSnapshot::default());
        assert!(event.quota_update().is_some());
        assert!(event.is_operational_only());
        assert!(!event.is_result());
    }
}
