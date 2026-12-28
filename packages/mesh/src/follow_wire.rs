//! What one machine sends another to follow a conversation there
//! (`POST /api/mesh/sessions/{session_uuid}/follow`), to message it
//! (`…/messages`) and to answer one of its gates (`…/gates/respond`).

use serde::{Deserialize, Serialize};

/// The longest a follow request waits for a change before it answers: an
/// idle followed conversation costs one request a minute, kept under the
/// usual 60 s idle timeout of proxies and NAT.
pub const FOLLOW_WAIT_MAX_MS: u64 = 50_000;

/// The path of `session_uuid`'s follow route.
pub fn follow_path(session_uuid: &str) -> String {
    format!("/api/mesh/sessions/{session_uuid}/follow")
}

/// The path of `session_uuid`'s message route.
pub fn messages_path(session_uuid: &str) -> String {
    format!("/api/mesh/sessions/{session_uuid}/messages")
}

/// The path of `session_uuid`'s gate answer route.
pub fn gate_respond_path(session_uuid: &str) -> String {
    format!("/api/mesh/sessions/{session_uuid}/gates/respond")
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FollowRequest {
    /// The snapshot `version` the follower holds: the answer waits until the
    /// conversation differs from it (or `wait_ms` runs out).
    #[serde(default)]
    pub version: Option<String>,
    /// How long to wait for a change; at most [`FOLLOW_WAIT_MAX_MS`].
    #[serde(default)]
    pub wait_ms: u64,
    /// Turn ends the follower already has: only later ones come back.
    #[serde(default)]
    pub replies_after: i64,
    /// The conversation that follows, on the calling machine: only the turn
    /// ends it waits for come back, and only its waits keep the state
    /// running.
    pub source_session_uuid: String,
    /// The follower understands `waiting` turn ends (partial updates). One
    /// that predates them leaves it out and gets them as `failed`, with the
    /// same body: why no further reply comes, then the partial text.
    #[serde(default)]
    pub waiting_replies: bool,
}

/// Where the followed conversation stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FollowState {
    /// Its agent is working, or its first prompt is still on its way.
    Running,
    /// A gate (permission, question, plan) waits for an answer.
    Waiting,
    /// Its last turn ended.
    Done,
    /// Its last turn failed.
    Failed,
}

impl FollowState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Waiting => "waiting",
            Self::Done => "done",
            Self::Failed => "failed",
        }
    }
}

/// A pending gate of the followed conversation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerGate {
    pub request_id: String,
    /// `permission`, `question` or `plan`.
    pub kind: String,
    pub payload: serde_json::Value,
}

/// A turn of the followed conversation that ended, answering a request of
/// the follower (its brief, or a message it sent).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PeerReply {
    /// Increasing per machine: the follower keeps the last one it delivered.
    pub id: i64,
    /// `completed`, `waiting` (a partial update: no further reply comes for
    /// that request) or `failed`.
    pub status: String,
    /// The turn's final text, or why it failed.
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FollowSnapshot {
    pub session_uuid: String,
    pub conversation_uuid: String,
    pub title: String,
    pub state: FollowState,
    /// The conversation was archived there: nothing more will come.
    pub archived: bool,
    pub gates: Vec<PeerGate>,
    /// Turn ends for the follower after its `replies_after`.
    pub replies: Vec<PeerReply>,
    /// More turn ends wait past `replies`, for the next answer: a follower
    /// reads them before it ends the follow of an archived conversation.
    /// Absent from a machine that predates it.
    #[serde(default)]
    pub more_replies: bool,
    /// Changes whenever anything above does; sent back to wait for the next change.
    pub version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerMessageRequest {
    pub message: String,
    /// Sent again after a lost answer, it is not delivered twice.
    pub message_uuid: String,
    /// Record a reply wait: the turn's end comes back through the follow route.
    #[serde(default)]
    pub await_reply: bool,
    /// Whether that turn's end comes back as a reply, or only keeps the turn
    /// followed (`reply: none`). A machine that predates it wants it back.
    #[serde(default = "deliver_reply_by_default")]
    pub deliver_reply: bool,
    /// The conversation sending it, on the calling machine.
    pub source_session_uuid: String,
    /// Normalized repository identity (`projects.origin_identity`) of the
    /// sender's project. When present, the peer verifies the target session
    /// belongs to the same repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_origin_identity: Option<String>,
}

fn deliver_reply_by_default() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerMessageResponse {
    pub session_uuid: String,
    pub message_uuid: String,
    /// The wait whose end the follow route reports, when one was asked.
    pub reply_wait_id: Option<i64>,
    /// The message could not be delivered; it stays in the transcript.
    pub dispatch_error: Option<String>,
    /// Delivery was still running when the machine answered.
    pub dispatch_pending: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerGateAnswer {
    pub request_id: String,
    /// A `project_respond_gate` decision, as the agent wrote it.
    pub decision: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A machine that predates the reply choice wants every turn end back.
    #[test]
    fn a_message_from_an_older_machine_wants_its_reply() {
        let request: PeerMessageRequest = serde_json::from_value(serde_json::json!({
            "message": "Run them", "message_uuid": "u", "await_reply": true,
            "source_session_uuid": "s",
        }))
        .unwrap();
        assert!(request.deliver_reply);
    }

    #[test]
    fn a_bare_follow_request_answers_at_once_with_every_reply() {
        let request: FollowRequest =
            serde_json::from_str(r#"{"source_session_uuid":"s"}"#).unwrap();
        assert_eq!(request.source_session_uuid, "s");
        assert_eq!(request.wait_ms, 0);
        assert_eq!(request.replies_after, 0);
        assert!(request.version.is_none());
        assert!(
            !request.waiting_replies,
            "an older follower gets no partial status"
        );
        assert_eq!(
            serde_json::to_string(&FollowState::Waiting).unwrap(),
            "\"waiting\""
        );
    }

    #[test]
    fn a_follow_request_must_name_the_conversation_that_follows() {
        assert!(serde_json::from_str::<FollowRequest>("{}").is_err());
    }
}
