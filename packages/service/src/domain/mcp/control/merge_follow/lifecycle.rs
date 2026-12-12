//! Merge follows whose worker or service went away before they settled. Each
//! is settled as failed with what the lead has to do, so the lead is never
//! left waiting for a grouped report that would not come. Settling is a few
//! row updates and its errors go to the caller; the reports go out on their
//! own task, like every grouped report, so a lead that cannot be woken never
//! fails an archive, a delete or the startup.

use std::collections::BTreeSet;

use sqlx::{QueryBuilder, Sqlite};

use super::{report, settle_failed, tolerate_missing_table, MergeFollow};
use crate::app_state::AppState;
use crate::domain::mcp::control::scope::resolve_session_scope;
use crate::error::AppError;

const RESTARTED: &str = "the service restarted while CadencR was merging it; merge its branch \
                         yourself (it may already be in the base)";
/// Under SQLite's bound-parameter limit.
const CHUNK: usize = 500;

/// Why a worker's conversation went away before CadencR merged it.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Gone {
    Archived,
    Deleted,
}

impl Gone {
    fn problem(self) -> &'static str {
        match self {
            Self::Archived => "its conversation was archived before it finished",
            Self::Deleted => {
                "its conversation was deleted before it finished; its worktree may be gone"
            }
        }
    }
}

/// Settles the still-working merge follows of `feature_ids`' sessions as
/// failed, then reports to each lead that has nothing left in flight. A
/// worker already landing is left to that merge. A lead going away with its
/// workers gets no report. Before a delete, the report goes out before this
/// returns: deleting the worker's rows cascades its follow away, and the
/// report would lose it.
pub(crate) async fn settle_gone_workers(
    state: &AppState,
    feature_ids: &[i64],
    gone: Gone,
) -> Result<(), AppError> {
    let (leads, settled) = settle_gone(state, feature_ids, gone).await;
    match gone {
        Gone::Archived => {
            spawn_reports(state, leads.into_iter().collect());
            // The grouped report consumed its own waits. Settle any individual
            // replies owed by the same conversations as well.
            super::super::reply_wait::settle_archived(state, feature_ids).await?;
        }
        Gone::Deleted => {
            for lead in leads {
                report(state, lead).await;
            }
        }
    }
    settled
}

async fn settle_gone(
    state: &AppState,
    feature_ids: &[i64],
    gone: Gone,
) -> (BTreeSet<i64>, Result<(), AppError>) {
    let mut leads = BTreeSet::new();
    let mut first_error = None;
    let claimed = match claim_working(state, feature_ids).await {
        Ok(claimed) => claimed,
        Err(error) => return (leads, Err(error)),
    };
    for follow in claimed {
        if let Err(error) = settle_failed(state, &follow, gone.problem()).await {
            first_error.get_or_insert(error);
        }
        let lead = follow.requester_session_id;
        match resolve_session_scope(&state.write_pool, lead).await {
            Ok(scope) if feature_ids.contains(&scope.feature_id) => {}
            Ok(_) => {
                leads.insert(lead);
            }
            Err(error) => {
                first_error.get_or_insert(error);
            }
        }
    }
    (leads, first_error.map_or(Ok(()), Err))
}

/// The same `working -> landing` claim as a turn end, so a worker whose turn
/// ends meanwhile and this call cannot both settle it.
async fn claim_working(
    state: &AppState,
    feature_ids: &[i64],
) -> Result<Vec<MergeFollow>, AppError> {
    // Most archives and deletes involve no merge follow: no write for them.
    let any_working = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM agent_spawn_merge_follows WHERE status = 'working')",
    )
    .fetch_one(&state.read_pool)
    .await;
    if !tolerate_missing_table::<bool>(any_working)? {
        return Ok(Vec::new());
    }
    let mut claimed = Vec::new();
    for chunk in feature_ids.chunks(CHUNK) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "UPDATE agent_spawn_merge_follows SET status = 'landing'
             WHERE status = 'working' AND responder_session_id IN (
                 SELECT id FROM agent_sessions WHERE feature_id IN (",
        );
        let mut ids = query.separated(", ");
        for id in chunk {
            ids.push_bind(id);
        }
        ids.push_unseparated(
            ")) RETURNING responder_session_id, requester_session_id, base_branch, attempts",
        );
        claimed.extend(query.build_query_as().fetch_all(&state.write_pool).await?);
    }
    Ok(claimed)
}

/// Settles the follows the previous service process left `landing`, then
/// sends every grouped report that was due. Run it before any agent turn
/// resumes, so no new merge is landing yet. An interrupted merge may or may
/// not have landed, and may have left the base checkout mid-merge: CadencR
/// does not retry it blind, the lead gets the branch to check and land.
pub(crate) async fn recover_at_startup(state: &AppState) -> Result<(), AppError> {
    let settled = settle_interrupted(state).await;
    let due = due_reports(state).await;
    if let Ok(leads) = &due {
        spawn_reports(state, leads.clone());
    }
    settled.and(due.map(drop))
}

async fn settle_interrupted(state: &AppState) -> Result<(), AppError> {
    let interrupted = sqlx::query_as(
        "SELECT responder_session_id, requester_session_id, base_branch, attempts
         FROM agent_spawn_merge_follows WHERE status = 'landing'",
    )
    .fetch_all(&state.write_pool)
    .await;
    let mut first_error = None;
    for follow in tolerate_missing_table::<Vec<MergeFollow>>(interrupted)? {
        if let Err(error) = settle_failed(state, &follow, RESTARTED).await {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// Leads with a settled, unreported worker: `flush` sends those with
/// nothing left in flight.
async fn due_reports(state: &AppState) -> Result<Vec<i64>, AppError> {
    let leads = sqlx::query_scalar(
        "SELECT DISTINCT requester_session_id FROM agent_spawn_merge_follows
         WHERE reported_at IS NULL AND status IN ('merged', 'failed')",
    )
    .fetch_all(&state.write_pool)
    .await;
    tolerate_missing_table(leads)
}

fn spawn_reports(state: &AppState, leads: Vec<i64>) {
    if leads.is_empty() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        for lead in leads {
            report(&state, lead).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::report::flush;
    use super::super::tests::{reports, state};
    use super::*;

    async fn status(pool: &sqlx::SqlitePool, responder: i64) -> (String, Option<String>) {
        sqlx::query_as(
            "SELECT status, summary FROM agent_spawn_merge_follows WHERE responder_session_id = ?",
        )
        .bind(responder)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn set_status(pool: &sqlx::SqlitePool, responder: i64, status: &str) {
        sqlx::query(
            "UPDATE agent_spawn_merge_follows SET status = ? WHERE responder_session_id = ?",
        )
        .bind(status)
        .bind(responder)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn a_merge_cut_by_a_restart_is_reported_as_not_merged() {
        let (pool, state) = state().await;
        set_status(&pool, 2, "landing").await;
        set_status(&pool, 3, "merged").await;
        settle_interrupted(&state).await.unwrap();
        assert_eq!(due_reports(&state).await.unwrap(), vec![1]);
        // No runtime in tests: the report is persisted, then its dispatch fails.
        let error = flush(&state, 1).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));
        let (landed, summary) = status(&pool, 2).await;
        assert_eq!(landed, "failed");
        assert!(summary.unwrap().contains(
            "NOT merged: the service restarted while CadencR was merging it; merge its branch"
        ));
        let sent = reports(&pool).await;
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("CadencR merged 1 of 2"));

        assert!(due_reports(&state).await.unwrap().is_empty());
        assert_eq!(reports(&pool).await.len(), 1);
    }

    #[tokio::test]
    async fn a_restart_leaves_working_follows_to_their_turn_end() {
        let (pool, state) = state().await;
        recover_at_startup(&state).await.unwrap();
        assert_eq!(status(&pool, 2).await.0, "working");
        assert!(due_reports(&state).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_archived_worker_settles_and_the_last_one_reports() {
        let (pool, state) = state().await;
        set_status(&pool, 3, "landing").await;
        let (leads, settled) = settle_gone(&state, &[41, 42], Gone::Archived).await;
        settled.unwrap();
        assert_eq!(leads.into_iter().collect::<Vec<_>>(), vec![1]);
        flush(&state, 1).await.unwrap();
        let (w1, summary) = status(&pool, 2).await;
        assert_eq!(w1, "failed");
        assert!(summary
            .unwrap()
            .contains("NOT merged: its conversation was archived before it finished"));
        assert_eq!(status(&pool, 3).await.0, "landing", "its merge settles it");
        assert!(reports(&pool).await.is_empty(), "W2 is still landing");

        set_status(&pool, 3, "working").await;
        settle_gone(&state, &[42], Gone::Deleted).await.1.unwrap();
        let error = flush(&state, 1).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));
        let sent = reports(&pool).await;
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("its conversation was deleted before it finished"));
    }

    #[tokio::test]
    async fn a_lead_archived_with_its_workers_gets_no_report() {
        let (pool, state) = state().await;
        let (leads, settled) = settle_gone(&state, &[40, 41, 42], Gone::Archived).await;
        settled.unwrap();
        assert!(leads.is_empty());
        assert_eq!(status(&pool, 2).await.0, "failed");
        assert!(reports(&pool).await.is_empty());
    }

    #[tokio::test]
    async fn a_follow_whose_worker_cannot_be_read_still_settles() {
        let (pool, state) = state().await;
        let follow = match super::super::claim(&pool, 2).await.unwrap() {
            super::super::Claim::Land(follow) => follow,
            _ => panic!("session 2 is not working"),
        };
        // Its branch cannot be read any more.
        sqlx::query("DROP TABLE feature_settings")
            .execute(&pool)
            .await
            .unwrap();
        settle_failed(&state, &follow, RESTARTED).await.unwrap();
        let (status, summary) = status(&pool, 2).await;
        assert_eq!(status, "failed");
        assert!(summary
            .unwrap()
            .starts_with("session 2: NOT merged: the service restarted"));
    }

    #[tokio::test]
    async fn settling_needs_no_write_without_working_follows() {
        let (pool, state) = state().await;
        sqlx::query("UPDATE agent_spawn_merge_follows SET status = 'merged'")
            .execute(&pool)
            .await
            .unwrap();
        assert!(claim_working(&state, &[41, 42]).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_deleted_worker_is_reported_before_its_rows_go() {
        let (pool, state) = state().await;
        set_status(&pool, 2, "merged").await;
        settle_gone_workers(&state, &[42], Gone::Deleted)
            .await
            .unwrap();
        // The report is persisted before the call returns (its dispatch fails:
        // no runtime in tests), so the delete that follows cannot lose it.
        let sent = reports(&pool).await;
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("\"W2\" (session 3): NOT merged: its conversation was deleted"));
    }
}
