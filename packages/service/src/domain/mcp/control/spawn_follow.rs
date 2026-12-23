use serde::{Deserialize, Serialize};

use super::spawn_session::SpawnSessionRequest;
use crate::error::AppError;

#[derive(Debug, Deserialize)]
pub(super) struct SpawnFollowOptions {
    gates: Option<bool>,
    completion: Option<bool>,
    /// CadencR merges the child's branch into its base when it finishes and
    /// replies once for every such child (see `merge_follow`).
    merge: Option<bool>,
    /// Also reply when the user stops the child, instead of waiting for it.
    /// Not with `merge`, whose one reply waits for every child.
    stop: Option<bool>,
}

impl SpawnFollowOptions {
    /// Neither the child's gates nor its completion reach the parent agent.
    pub(super) fn detached() -> Self {
        Self {
            gates: Some(false),
            completion: Some(false),
            merge: Some(false),
            stop: Some(false),
        }
    }
}

impl SpawnSessionRequest {
    pub(super) fn follows_gates(&self) -> bool {
        self.follow
            .as_ref()
            .map(|follow| follow.gates.unwrap_or(true))
            .unwrap_or_else(|| self.link_to_current_session.unwrap_or(true))
    }

    /// A merge follow needs the child's turn end, so it implies completion.
    pub(super) fn follows_completion(&self) -> bool {
        if self.follows_merge() {
            return true;
        }
        self.follow
            .as_ref()
            .map(|follow| follow.completion.unwrap_or(true))
            .unwrap_or_else(|| self.await_result.unwrap_or(false))
    }

    pub(super) fn follows_merge(&self) -> bool {
        self.follow
            .as_ref()
            .and_then(|follow| follow.merge)
            .unwrap_or(false)
    }

    /// Only a wait for the child's reply can report its Stop.
    pub(super) fn follows_stop(&self) -> bool {
        self.follows_completion()
            && self
                .follow
                .as_ref()
                .and_then(|follow| follow.stop)
                .unwrap_or(false)
    }

    /// A stop reported on its own would settle a wait the grouped merge reply
    /// is meant to answer.
    pub(super) fn reject_stop_with_merge(&self) -> Result<(), AppError> {
        if self.follows_merge() && self.follows_stop() {
            return Err(AppError::BadRequest(
                "follow.stop does not work with follow.merge: leave one of them out".to_string(),
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
pub(super) struct SpawnFollowResponse {
    gates: bool,
    completion: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    merge: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    stop: bool,
    delivery: &'static str,
    #[serde(rename = "pollingRequired")]
    polling_required: bool,
}

impl SpawnFollowResponse {
    pub(super) fn from_request(request: &SpawnSessionRequest) -> Self {
        Self {
            gates: request.follows_gates(),
            completion: request.follows_completion(),
            merge: request.follows_merge(),
            stop: request.follows_stop(),
            delivery: "steer_current_turn",
            polling_required: false,
        }
    }

    /// A session followed from another machine: gates and completion only.
    pub(super) fn followed(gates: bool, completion: bool) -> Self {
        Self {
            gates,
            completion,
            merge: false,
            stop: false,
            delivery: "steer_current_turn",
            polling_required: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(extra: serde_json::Value) -> SpawnSessionRequest {
        let mut value = serde_json::json!({
            "source_feature_id": 1,
            "source_session_id": 2
        });
        value
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().expect("extra spawn fields").clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn follow_enables_reactive_gates_and_completion_by_default() {
        let request = request(serde_json::json!({ "follow": {} }));
        assert!(request.follows_gates());
        assert!(request.follows_completion());
    }

    #[test]
    fn legacy_spawn_defaults_to_gate_following_only() {
        let request = request(serde_json::json!({}));
        assert!(request.follows_gates());
        assert!(!request.follows_completion());
    }

    #[test]
    fn merge_follow_implies_completion_and_is_opt_in() {
        let merged = request(serde_json::json!({
            "follow": { "completion": false, "merge": true }
        }));
        assert!(merged.follows_merge());
        assert!(merged.follows_completion());
        assert!(!request(serde_json::json!({ "follow": {} })).follows_merge());
    }

    #[test]
    fn a_stop_is_only_reported_on_request_and_with_completion() {
        assert!(!request(serde_json::json!({ "follow": {} })).follows_stop());
        assert!(request(serde_json::json!({ "follow": { "stop": true } })).follows_stop());
        assert!(!request(serde_json::json!({
            "follow": { "completion": false, "stop": true }
        }))
        .follows_stop());
    }

    #[test]
    fn a_merge_follow_refuses_to_report_stops_one_by_one() {
        let both = request(serde_json::json!({ "follow": { "merge": true, "stop": true } }));
        assert!(both.reject_stop_with_merge().is_err());
        for alone in ["merge", "stop"] {
            let request = request(serde_json::json!({ "follow": { alone: true } }));
            assert!(request.reject_stop_with_merge().is_ok());
        }
    }

    #[test]
    fn follow_fields_are_explicit_opt_outs() {
        let request = request(serde_json::json!({
            "follow": { "gates": false, "completion": false }
        }));
        assert!(!request.follows_gates());
        assert!(!request.follows_completion());
    }
}
