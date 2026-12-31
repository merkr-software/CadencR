use crate::error::AppError;
use cadencr_conversations::session_status::is_active_db_state;

#[derive(Debug, sqlx::FromRow)]
pub(super) struct SessionScope {
    pub session_id: i64,
    pub feature_id: i64,
    pub feature_title: String,
    pub project_id: i64,
    pub status: String,
    pub pending_permission: Option<String>,
    pub pending_questions: Option<String>,
}

impl SessionScope {
    pub(super) fn is_active(&self) -> bool {
        is_active_db_state(
            &self.status,
            self.pending_permission.is_some(),
            self.pending_questions.is_some(),
        )
    }
}

pub(super) async fn resolve_session_scope(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<SessionScope, AppError> {
    sqlx::query_as(
        "SELECT s.id AS session_id, f.id AS feature_id, f.title AS feature_title,
                f.project_id, s.status, s.pending_permission, s.pending_questions
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         WHERE s.id = ? AND f.status <> 'provisional'",
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::NotFound(format!("session {session_id}")))
}
