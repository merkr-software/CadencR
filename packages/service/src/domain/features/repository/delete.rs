use sqlx::SqlitePool;

use crate::error::AppError;

pub async fn delete_feature(pool: &SqlitePool, id: i64) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    delete_feature_rows(&mut tx, id).await?;
    tx.commit().await?;
    Ok(())
}

/// Whether a message was ever saved in feature `id` (a prompt is saved before
/// its turn starts): a conversation without one is still unused.
pub(crate) async fn has_messages(
    conn: &mut sqlx::SqliteConnection,
    id: i64,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_messages WHERE session_id IN \
         (SELECT id FROM agent_sessions WHERE feature_id = ?))",
    )
    .bind(id)
    .fetch_one(conn)
    .await
}

/// Delete one feature and every row that references it without
/// `ON DELETE CASCADE`, children first, inside the caller's transaction.
/// [`delete_feature`] and project deletion share it, so a new non-cascading
/// child table only needs adding here.
pub(crate) async fn delete_feature_rows(
    conn: &mut sqlx::SqliteConnection,
    id: i64,
) -> Result<(), sqlx::Error> {
    // Visuals first: deleting the sessions before them would set each
    // version's `session_id` to NULL, rewriting its HTML just before the
    // feature's cascade deletes it. Then session children, then sessions;
    // tables declared with `ON DELETE CASCADE` follow on their own.
    const STATEMENTS: [&str; 8] = [
        "DELETE FROM visual_artifacts WHERE feature_id = ?",
        "DELETE FROM session_runtime_ids WHERE session_id IN (SELECT id FROM agent_sessions WHERE feature_id = ?)",
        "DELETE FROM agent_messages WHERE session_id IN (SELECT id FROM agent_sessions WHERE feature_id = ?)",
        "DELETE FROM agent_sessions WHERE feature_id = ?",
        "DELETE FROM feature_settings WHERE feature_id = ?",
        "DELETE FROM diff_comments WHERE feature_id = ?",
        "DELETE FROM diff_viewed_files WHERE feature_id = ?",
        "DELETE FROM features WHERE id = ?",
    ];
    for statement in STATEMENTS {
        sqlx::query(statement).bind(id).execute(&mut *conn).await?;
    }
    Ok(())
}
