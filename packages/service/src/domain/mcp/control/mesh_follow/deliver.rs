//! Hand what a followed conversation on another machine raised (a gate, a
//! turn's end) to the agent of the conversation here that follows it, as a
//! `<cadencr-gate>` / `<cadencr-reply>` naming that machine and the
//! conversation's uuid. Each delivery has a fixed message uuid, so one
//! retried after a restart is recorded and sent once.

use crate::domain::mcp::control::generated_message::dispatch_generated_prompt;
use crate::domain::mcp::control::send_message::publish_generated_user_message;
use crate::domain::mcp::state::McpControlContext;
use crate::domain::mesh::follow_wire::{PeerGate, PeerReply};
use crate::domain::sessions::user_messages::{
    find_user_message, persist_user_message, NewUserMessage,
};
use crate::error::AppError;
use crate::shared::markup::escape_attribute;

/// `agent_message_origins.note` of a gate relayed from another machine.
pub(crate) const GATE_NOTE: &str = "mesh_follow_gate";
/// `agent_message_origins.note` of a turn end relayed from another machine.
pub(crate) const REPLY_NOTE: &str = "mesh_follow_reply";

/// The followed conversation, as the envelopes name it.
pub(super) struct Origin<'a> {
    pub node_id: &'a str,
    pub machine_name: &'a str,
    pub session_uuid: &'a str,
    pub conversation_uuid: &'a str,
    pub title: &'a str,
}

impl Origin<'_> {
    fn attributes(&self) -> String {
        format!(
            "from-node=\"{}\" from-machine=\"{}\" from-session-uuid=\"{}\" \
             from-conversation-uuid=\"{}\" from-feature-title=\"{}\"",
            escape_attribute(self.node_id),
            escape_attribute(self.machine_name),
            escape_attribute(self.session_uuid),
            escape_attribute(self.conversation_uuid),
            escape_attribute(self.title),
        )
    }
}

/// The conversation here that receives the deliveries.
pub(super) struct Target {
    pub session_id: i64,
    pub feature_id: i64,
}

pub(super) fn gate_envelope(origin: &Origin<'_>, gate: &PeerGate) -> Result<String, AppError> {
    let body = serde_json::to_string_pretty(&gate.payload)
        .map_err(|error| AppError::internal(format!("gate payload: {error}")))?;
    Ok(format!(
        "<cadencr-gate {} kind=\"{}\" request-id=\"{}\">\n{body}\n</cadencr-gate>",
        origin.attributes(),
        escape_attribute(&gate.kind),
        escape_attribute(&gate.request_id),
    ))
}

/// A status this machine does not know (from a later version of the other
/// one) reads as `failed`: the body still says what happened.
pub(super) fn reply_envelope(origin: &Origin<'_>, reply: &PeerReply) -> String {
    let status = match reply.status.as_str() {
        status @ ("completed" | "waiting") => status,
        _ => "failed",
    };
    format!(
        "<cadencr-reply {} status=\"{status}\" link=\"followed\">\n{}\n</cadencr-reply>",
        origin.attributes(),
        reply.body,
    )
}

/// One delivery's message uuid: the same for the same gate or turn end of
/// the same followed conversation.
pub(super) fn delivery_uuid(origin: &Origin<'_>, what: &str) -> uuid::Uuid {
    let name = format!(
        "cadencr-mesh-follow:{}:{}:{what}",
        origin.node_id, origin.session_uuid
    );
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_OID, name.as_bytes())
}

/// What became of a delivery.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Delivered {
    Yes,
    /// The conversation here was archived: nothing was written or handed over.
    TargetArchived,
}

/// Record `envelope` in the target's transcript and hand it to its agent.
/// Recorded already (a retry after a restart): handed over again only when
/// its first hand-off never began, which a crash in between leaves behind,
/// and as it was recorded: the machine or conversation may have been
/// renamed since, which changes the envelope rebuilt for the retry.
/// A failed hand-off stays visible on the message, as for a local child.
/// Never into an archived conversation: the archive is checked inside the
/// transaction that writes the message (so none commits in between), and
/// again before the hand-over.
pub(super) async fn deliver(
    state: &McpControlContext,
    target: &Target,
    envelope: &str,
    note: &str,
    message_uuid: uuid::Uuid,
) -> Result<Delivered, AppError> {
    let mut tx = state.write_pool.begin().await?;
    let recorded =
        find_user_message(&mut *tx, target.session_id, &message_uuid.to_string()).await?;
    let envelope = recorded.as_ref().map_or(envelope, |m| m.content.as_str());
    let message = persist_user_message(
        &mut tx,
        NewUserMessage {
            session_id: target.session_id,
            content: envelope,
            message_uuid,
            delivery_state: Some("pending_agent"),
        },
    )
    .await?;
    if archived(&mut tx, target.feature_id).await? {
        tx.rollback().await?;
        return Ok(Delivered::TargetArchived);
    }
    if !message.inserted {
        tx.commit().await?;
        if never_handed_over(&state.read_pool, message.id).await? {
            return dispatch(state, target, envelope, message_uuid).await;
        }
        return Ok(Delivered::Yes);
    }
    sqlx::query(
        "INSERT INTO agent_message_origins (message_id, origin_kind, note)
         VALUES (?, 'system_generated', ?)",
    )
    .bind(message.id)
    .bind(note)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    let origin =
        crate::domain::sessions::repository::get_message_origin(&state.write_pool, message.id)
            .await?
            .ok_or_else(|| AppError::internal(format!("message {} lost its origin", message.id)))?;
    publish_generated_user_message(state, target.feature_id, &message, origin).await?;
    dispatch(state, target, envelope, message_uuid).await
}

/// Whether the conversation `feature_id` is archived (or gone). On the
/// connection given, so the check can run inside a transaction.
async fn archived(
    connection: &mut sqlx::SqliteConnection,
    feature_id: i64,
) -> Result<bool, AppError> {
    Ok(
        sqlx::query_scalar("SELECT status = 'archived' FROM features WHERE id = ?")
            .bind(feature_id)
            .fetch_optional(connection)
            .await?
            .unwrap_or(true),
    )
}

/// Still waiting for its agent, and no dispatch of it ever started.
async fn never_handed_over(pool: &sqlx::SqlitePool, message_id: i64) -> Result<bool, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT m.delivery_state = 'pending_agent'
                AND NOT EXISTS (SELECT 1 FROM agent_message_dispatches d
                                WHERE d.message_id = m.id)
         FROM agent_messages m WHERE m.id = ?",
    )
    .bind(message_id)
    .fetch_one(pool)
    .await?)
}

async fn dispatch(
    state: &McpControlContext,
    target: &Target,
    envelope: &str,
    message_uuid: uuid::Uuid,
) -> Result<Delivered, AppError> {
    let mut connection = state.read_pool.acquire().await?;
    if archived(&mut connection, target.feature_id).await? {
        return Ok(Delivered::TargetArchived);
    }
    drop(connection);
    let delivery = dispatch_generated_prompt(
        state,
        target.feature_id,
        target.session_id,
        envelope,
        message_uuid,
    )
    .await;
    if let Err(error) = &delivery {
        // The message is in the transcript, marked undelivered (the user
        // sees it there): report the failure without trying it again.
        tracing::warn!(target.session_id, error = %error, "a relayed mesh event was not delivered");
    }
    Ok(Delivered::Yes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Origin<'static> {
        Origin {
            node_id: "0b9f3c4e-0000-4aaa-8bbb-000000000002",
            machine_name: "Studio \"B\"",
            session_uuid: "0b9f3c4e-0000-4aaa-8bbb-000000000003",
            conversation_uuid: "0b9f3c4e-0000-4aaa-8bbb-000000000004",
            title: "Run <tests>",
        }
    }

    #[test]
    fn envelopes_name_the_machine_and_the_conversation_uuid() {
        let gate = PeerGate {
            request_id: "req-1".into(),
            kind: "permission".into(),
            payload: serde_json::json!({ "tool_name": "Bash" }),
        };
        let text = gate_envelope(&origin(), &gate).unwrap();
        assert!(
            text.starts_with("<cadencr-gate from-node=\"0b9f3c4e-0000-4aaa-8bbb-000000000002\"")
        );
        assert!(text.contains("from-machine=\"Studio &quot;B&quot;\""));
        assert!(text.contains("from-feature-title=\"Run &lt;tests&gt;\""));
        assert!(text.contains("request-id=\"req-1\""));
        assert!(!text.contains("from-session=\""), "no local id: {text}");
        let reply = PeerReply {
            id: 4,
            status: "completed".into(),
            body: "All green".into(),
        };
        let text = reply_envelope(&origin(), &reply);
        assert!(text.contains("status=\"completed\" link=\"followed\""));
        assert!(text.ends_with("All green\n</cadencr-reply>"));
        for (sent, shown) in [
            ("waiting", "waiting"),
            ("failed", "failed"),
            ("later", "failed"),
        ] {
            let reply = PeerReply {
                status: sent.into(),
                ..reply.clone()
            };
            let text = reply_envelope(&origin(), &reply);
            assert!(text.contains(&format!("status=\"{shown}\" link")), "{text}");
        }
    }

    /// An archived conversation receives nothing: the message is not kept.
    #[tokio::test]
    async fn an_archived_target_receives_nothing() {
        use crate::shared::migrate::{run_migrations, MigrationContext};
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'P', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (43, 7, 'Lead', 'archived', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (888, 43, 'session', 'idle');",
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = McpControlContext::quiet(pool);
        let target = Target {
            session_id: 888,
            feature_id: 43,
        };
        let uuid = delivery_uuid(&origin(), "reply:1");
        let delivered = deliver(&state, &target, "<cadencr-reply/>", REPLY_NOTE, uuid)
            .await
            .unwrap();
        assert_eq!(delivered, Delivered::TargetArchived);
        let kept: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages")
            .fetch_one(&state.read_pool)
            .await
            .unwrap();
        assert_eq!(kept, 0);
    }

    /// Recorded before a crash, then retried once the machine was renamed:
    /// the retry keeps the recorded envelope instead of failing for good.
    #[tokio::test]
    async fn a_retry_after_a_rename_keeps_the_recorded_envelope() {
        use crate::shared::migrate::{run_migrations, MigrationContext};
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        let uuid = delivery_uuid(&origin(), "reply:1");
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'P', '/tmp/p');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (43, 7, 'Lead', 'active', 'ws-session');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status)
             VALUES (888, 43, 'session', 'idle');",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages
                 (session_id, role, content, message_type, message_uuid, delivery_state)
             VALUES (888, 'user', '<cadencr-reply from-machine=\"Old\"/>', 'user_message',
                     ?, 'received_agent')",
        )
        .bind(uuid.to_string())
        .execute(&pool)
        .await
        .unwrap();
        let state = McpControlContext::quiet(pool);
        let target = Target {
            session_id: 888,
            feature_id: 43,
        };
        let renamed = "<cadencr-reply from-machine=\"New\"/>";
        let delivered = deliver(&state, &target, renamed, REPLY_NOTE, uuid)
            .await
            .unwrap();
        assert_eq!(delivered, Delivered::Yes);
        let kept: Vec<String> = sqlx::query_scalar("SELECT content FROM agent_messages")
            .fetch_all(&state.read_pool)
            .await
            .unwrap();
        assert_eq!(kept, ["<cadencr-reply from-machine=\"Old\"/>"]);
    }

    #[test]
    fn a_delivery_keeps_its_uuid_across_retries() {
        assert_eq!(
            delivery_uuid(&origin(), "gate:req-1"),
            delivery_uuid(&origin(), "gate:req-1")
        );
        assert_ne!(
            delivery_uuid(&origin(), "gate:req-1"),
            delivery_uuid(&origin(), "reply:4")
        );
    }
}
