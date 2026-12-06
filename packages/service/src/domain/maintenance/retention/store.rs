//! Eligibility checks and guarded writes of the retention walk.
//!
//! Every lossy write re-checks eligibility inside the same SQLite statement, so
//! `update_status` restoring the feature, a schedule adding a message, or a
//! running shell replacing the row after the sweep loaded it all win. Every
//! check embeds the same [`feature_eligible_sql`] fragment.

use sqlx::SqlitePool;

use super::super::compaction::CompactedSnapshot;
use super::queries::{feature_eligible_sql, DUE_FEATURES_SQL};

/// Rewrite one row only while it holds the content the sweep compacted and
/// the feature owning its session is still eligible.
const STORE_ROW_SQL: &str = concat!(
    "UPDATE agent_messages SET content = ? \
     WHERE id = ? AND content = ? AND EXISTS ( \
       SELECT 1 FROM agent_sessions s JOIN features f ON f.id = s.feature_id \
       WHERE s.id = agent_messages.session_id AND f.id = ? AND ",
    feature_eligible_sql!(),
    ")"
);

/// Written with the sweep's start, so a sweep marks each feature once
/// however many of its rows it rewrites.
const MARK_CONTENT_COMPACTED_SQL: &str = "UPDATE features SET content_compacted_at = ? \
     WHERE id = ? AND content_compacted_at IS NOT ?";

const STILL_ELIGIBLE_SQL: &str = concat!(
    "SELECT EXISTS (SELECT 1 FROM features f WHERE f.id = ? AND ",
    feature_eligible_sql!(),
    ")"
);

const STAMP_COMPACTED_SQL: &str = concat!(
    "UPDATE features AS f SET compacted_at = datetime('now') WHERE f.id = ? AND ",
    feature_eligible_sql!()
);

fn window(days: i64) -> String {
    format!("-{days} days")
}

pub(super) async fn due_features(pool: &SqlitePool, days: i64) -> Result<Vec<i64>, sqlx::Error> {
    sqlx::query_scalar::<_, i64>(DUE_FEATURES_SQL)
        .bind(window(days))
        .bind(window(days))
        .fetch_all(pool)
        .await
}

/// When the sweep started, in SQLite's `datetime` format: the
/// `content_compacted_at` every rewrite of the sweep records.
pub(super) async fn sweep_started_at(pool: &SqlitePool) -> Result<String, sqlx::Error> {
    sqlx::query_scalar::<_, String>("SELECT datetime('now')")
        .fetch_one(pool)
        .await
}

/// Persist one lossy rewrite only while its owning feature is still eligible,
/// and record on the feature, in the same transaction, that its content was
/// compacted. That marker (`content_compacted_at`) is what the desktop warns
/// from; unlike `compacted_at` it survives un-archiving and new activity, and
/// it is written only when a row really changed.
///
/// The archive, latest-activity, and original-content checks are part of the
/// same SQLite statement as the update. Separate preflights leave races where
/// `update_status` can restore the feature, a schedule can add a message, or a
/// running shell can replace the message after cleanup loaded it.
pub(super) async fn store_compacted_if_eligible(
    pool: &SqlitePool,
    feature_id: i64,
    message_id: i64,
    snapshot: &CompactedSnapshot,
    days: i64,
    sweep_started_at: &str,
) -> Result<bool, sqlx::Error> {
    let mut tx = pool.begin().await?;
    let rewritten = sqlx::query(STORE_ROW_SQL)
        .bind(&snapshot.replacement)
        .bind(message_id)
        .bind(&snapshot.original)
        .bind(feature_id)
        .bind(window(days))
        .bind(window(days))
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1;
    if !rewritten {
        tx.rollback().await?;
        return Ok(false);
    }
    sqlx::query(MARK_CONTENT_COMPACTED_SQL)
        .bind(sweep_started_at)
        .bind(feature_id)
        .bind(sweep_started_at)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

pub(super) async fn still_eligible(
    pool: &SqlitePool,
    feature_id: i64,
    days: i64,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar::<_, bool>(STILL_ELIGIBLE_SQL)
        .bind(feature_id)
        .bind(window(days))
        .bind(window(days))
        .fetch_one(pool)
        .await
}

/// Stamp the feature only if it is still archived and still past both clocks.
///
/// A user can un-archive a feature while the sweep is walking it. `update_status`
/// clears `compacted_at` on the way out, so an unguarded stamp here would race
/// it and leave a stale timestamp on an active feature — which
/// `DUE_FEATURES_SQL` reads as "already done", permanently excluding the feature
/// from every future sweep.
pub(super) async fn stamp_compacted(
    pool: &SqlitePool,
    feature_id: i64,
    days: i64,
) -> Result<bool, sqlx::Error> {
    sqlx::query(STAMP_COMPACTED_SQL)
        .bind(feature_id)
        .bind(window(days))
        .bind(window(days))
        .execute(pool)
        .await
        .map(|result| result.rows_affected() == 1)
}
