//! The walk of one feature during a retention sweep: its sessions in turn,
//! each paged by message id, every rewrite guarded by the store.

use std::time::Duration;

use sqlx::SqlitePool;

use super::super::compaction::{self, CompactionError, ToolRow};
use super::policy::PolicyGuard;
use super::queries::{
    CALL_HAS_PATCH_SQL, FEATURE_MESSAGE_SQL, FEATURE_SESSIONS_SQL, IS_SUBAGENT_CALL_SQL,
    SESSION_CANDIDATES_SQL,
};
use super::runner::SweepProgress;
use super::store::{stamp_compacted, still_eligible, store_compacted_if_eligible};
use crate::domain::sessions::repository::truncation::{
    is_file_change_tool_name, BASH_OUTPUT_MAX_LINES,
};

/// Message ids per batch. Large payloads are fetched individually afterward.
pub(super) const MESSAGE_BATCH: i64 = 16;

/// Yield the writer after a batch that rewrote rows, while the user is driving
/// an agent. Candidate reads run on the read pool and never block a writer in
/// WAL mode, so a batch that changed nothing goes straight on.
const BATCH_PAUSE: Duration = Duration::from_millis(50);

/// How far the walk of a feature or a session got.
pub(super) struct WalkResult {
    pub rewritten: u64,
    pub complete: bool,
}

impl WalkResult {
    fn interrupted(rewritten: u64) -> Self {
        Self {
            rewritten,
            complete: false,
        }
    }

    fn complete(rewritten: u64) -> Self {
        Self {
            rewritten,
            complete: true,
        }
    }
}

/// One candidate row of a feature, without its payload.
#[derive(sqlx::FromRow)]
struct Candidate {
    id: i64,
    message_type: String,
    tool_name: Option<String>,
    session_id: i64,
    tool_use_id: Option<String>,
}

/// What happened to one candidate row.
enum RowOutcome {
    Unchanged,
    Rewritten,
    /// The row, the feature or the policy changed: stop walking the feature.
    Stop,
}

/// One sweep's walk: its pools, window, and start time.
pub(super) struct Walk<'a> {
    pub read_pool: &'a SqlitePool,
    pub write_pool: &'a SqlitePool,
    pub days: i64,
    pub started_at: &'a str,
}

impl Walk<'_> {
    /// Walk one feature's sessions in turn. Errors abort this feature only —
    /// rows already rewritten stay rewritten, which is safe because the
    /// transform is idempotent.
    pub(super) async fn feature(
        &self,
        feature_id: i64,
        policy: &mut PolicyGuard,
    ) -> Result<WalkResult, CompactionError> {
        let sessions = sqlx::query_scalar::<_, i64>(FEATURE_SESSIONS_SQL)
            .bind(feature_id)
            .fetch_all(self.read_pool)
            .await?;
        let mut rewritten = 0u64;
        for session_id in sessions {
            let session = self.session(feature_id, session_id, policy).await?;
            rewritten += session.rewritten;
            if !session.complete {
                return Ok(WalkResult::interrupted(rewritten));
            }
        }
        Ok(WalkResult::complete(rewritten))
    }

    async fn session(
        &self,
        feature_id: i64,
        session_id: i64,
        policy: &mut PolicyGuard,
    ) -> Result<WalkResult, CompactionError> {
        let mut cursor = 0i64;
        let mut rewritten = 0u64;
        loop {
            // Re-check every batch so a feature restored mid-sweep stops promptly.
            if !policy.is_current(self.days) {
                tracing::info!(feature_id, "retention: policy changed, stopping feature");
                return Ok(WalkResult::interrupted(rewritten));
            }
            if !still_eligible(self.read_pool, feature_id, self.days).await? {
                tracing::info!(
                    feature_id,
                    "retention: feature became active or received recent activity, stopping"
                );
                return Ok(WalkResult::interrupted(rewritten));
            }

            let candidates = sqlx::query_as::<_, Candidate>(SESSION_CANDIDATES_SQL)
                .bind(session_id)
                .bind(cursor)
                .bind(compaction::TEXT_LIMIT as i64)
                .bind(BASH_OUTPUT_MAX_LINES as i64)
                .bind(MESSAGE_BATCH)
                .fetch_all(self.read_pool)
                .await?;
            if candidates.is_empty() {
                return Ok(WalkResult::complete(rewritten));
            }

            let rewritten_before = rewritten;
            for candidate in candidates {
                cursor = candidate.id;
                match self.row(feature_id, candidate, policy).await? {
                    RowOutcome::Unchanged => {}
                    RowOutcome::Rewritten => rewritten += 1,
                    RowOutcome::Stop => return Ok(WalkResult::interrupted(rewritten)),
                }
            }
            if rewritten > rewritten_before {
                tokio::time::sleep(BATCH_PAUSE).await;
            }
        }
    }

    async fn row(
        &self,
        feature_id: i64,
        candidate: Candidate,
        policy: &mut PolicyGuard,
    ) -> Result<RowOutcome, CompactionError> {
        let row = tool_row(self.read_pool, &candidate).await?;
        let Some(content) = sqlx::query_scalar::<_, String>(FEATURE_MESSAGE_SQL)
            .bind(candidate.id)
            .fetch_optional(self.read_pool)
            .await?
        else {
            return Ok(RowOutcome::Unchanged);
        };
        let Some(snapshot) =
            compaction::compact_content_async(content, candidate.tool_name, row).await?
        else {
            return Ok(RowOutcome::Unchanged);
        };
        if !policy.is_current(self.days) {
            tracing::info!(feature_id, "retention: policy changed, stopping feature");
            return Ok(RowOutcome::Stop);
        }
        let stored = store_compacted_if_eligible(
            self.write_pool,
            feature_id,
            candidate.id,
            &snapshot,
            self.days,
            self.started_at,
        )
        .await?;
        if stored {
            Ok(RowOutcome::Rewritten)
        } else {
            tracing::info!(
                feature_id,
                "retention: message or feature changed before update; leaving it pending"
            );
            Ok(RowOutcome::Stop)
        }
    }

    /// Stamp a fully walked feature. Returns 1 when it was stamped.
    pub(super) async fn stamp(&self, feature_id: i64, sweep: &mut SweepProgress) -> u64 {
        match stamp_compacted(self.write_pool, feature_id, self.days).await {
            Ok(true) => 1,
            Ok(false) => {
                tracing::info!(
                    feature_id,
                    "retention: feature became ineligible before completion stamp"
                );
                0
            }
            Err(error) => {
                sweep.failed += 1;
                tracing::warn!(
                    feature_id,
                    "retention: failed to stamp compacted_at: {error}"
                );
                0
            }
        }
    }
}

/// Classify a candidate. The registry tells a sub-agent's report. A file-change
/// output keeps its diff whole when its call has no `patch_text`, because the
/// transcript then draws the diff from it.
async fn tool_row(pool: &SqlitePool, candidate: &Candidate) -> Result<ToolRow, sqlx::Error> {
    if candidate.message_type == "tool_call" {
        return Ok(ToolRow::Call);
    }
    let keep_diff = match &candidate.tool_use_id {
        Some(tool_use_id) if is_file_change_tool_name(candidate.tool_name.as_deref()) => {
            !sqlx::query_scalar::<_, bool>(CALL_HAS_PATCH_SQL)
                .bind(candidate.session_id)
                .bind(tool_use_id)
                .fetch_one(pool)
                .await?
        }
        _ => false,
    };
    let subagent = match &candidate.tool_use_id {
        Some(tool_use_id) => {
            sqlx::query_scalar::<_, bool>(IS_SUBAGENT_CALL_SQL)
                .bind(candidate.session_id)
                .bind(tool_use_id)
                .fetch_one(pool)
                .await?
        }
        None => false,
    };
    Ok(ToolRow::Output {
        keep_diff,
        subagent,
    })
}
