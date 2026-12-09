//! `follow.merge` on `project_spawn_session`: CadencR lands an orchestrated
//! worker's work itself, so the lead spends no turn per worker.
//!
//! When a merge-followed child ends its turn, CadencR merges the child's
//! branch into its base (the same merge as `project_merge_session`). A merge
//! the child can fix (a conflict, nothing committed) goes back to it, at most
//! [`MAX_FIX_ATTEMPTS`] times, with what to fix: it knows its own change.
//! The lead hears nothing until every merge-followed child it spawned has
//! settled, merged or failed; then it gets one `<cadencr-reply>` listing them
//! all. A lead that waited for four workers wakes once instead of once per
//! worker plus once per merge.
//!
//! A follow is `working` while the child works, `landing` while CadencR
//! merges it (claimed by one statement, so one merge runs per turn end), then
//! `merged` or `failed`. Replies the child owes other sessions are delivered
//! as usual.

#[path = "merge_follow/brief.rs"]
mod brief;
#[path = "merge_follow/lifecycle.rs"]
mod lifecycle;
#[path = "merge_follow/report.rs"]
mod report;

pub(super) use brief::worker_brief;
pub(crate) use lifecycle::{recover_at_startup, settle_gone_workers, Gone};

use self::report::{flush, Settled};
use super::merge_session::{merge, MergeSessionResponse};
use super::reply_wait::{consume_armed, missing_table};
use super::requester_delivery::deliver;
use super::scope::{resolve_session_scope, SessionScope};
use crate::app_state::AppState;
use crate::domain::git::service::recorded_feature_branch;
use crate::domain::mcp::message_queries::latest_assistant_text;
use crate::error::AppError;
use std::time::Duration;

const TABLE: &str = "agent_spawn_merge_follows";
/// How many times a child is asked to make its branch mergeable before the
/// lead gets the item back as not merged.
const MAX_FIX_ATTEMPTS: i64 = 2;
const FIX_NOTE: &str = "automatic merge fix request from follow.merge";
/// A child that fails at once (a worktree that cannot be created) usually
/// fails while its lead is still spawning its siblings, which then fail the
/// same way: waiting this long before reporting puts them in one report.
const FAILURE_GRACE: Duration = Duration::from_secs(3);
/// A merge refused because another Git mutation holds the base's checkout
/// (the lead or the user merging at that moment) is retried this often.
const BUSY_RETRIES: u32 = 5;
const BUSY_PAUSE: Duration = Duration::from_secs(2);

/// How the merge-followed child's turn ended.
pub(crate) enum TurnEnd {
    Completed,
    Failed(String),
}

#[derive(Debug, Clone, sqlx::FromRow)]
struct MergeFollow {
    responder_session_id: i64,
    requester_session_id: i64,
    base_branch: String,
    attempts: i64,
}

/// The branch a merge-followed child lands in. The caller names it: the
/// worker takes it in before CadencR merges into it.
pub(super) fn merge_follow_base(
    follows_merge: bool,
    base_branch: Option<&str>,
) -> Result<Option<String>, AppError> {
    match (follows_merge, base_branch) {
        (false, _) => Ok(None),
        (true, Some(base)) => Ok(Some(base.to_string())),
        (true, None) => Err(AppError::BadRequest(
            "follow.merge needs branch { mode: new_worktree, base: <branch> }: the child's \
             branch lands in base"
                .to_string(),
        )),
    }
}

/// Records that `responder`'s branch lands in `base_branch` when it finishes.
pub(super) async fn register(
    pool: &sqlx::SqlitePool,
    requester_session_id: i64,
    responder_session_id: i64,
    base_branch: &str,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO agent_spawn_merge_follows
         (responder_session_id, requester_session_id, base_branch) VALUES (?, ?, ?)",
    )
    .bind(responder_session_id)
    .bind(requester_session_id)
    .bind(base_branch)
    .execute(pool)
    .await?;
    Ok(())
}

/// Takes over the reply a merge-followed child owes its lead when its turn
/// ends: returns the lead's session id, whose waits on this child the grouped
/// report answers, or `None` for a session nobody merge-follows. The merge
/// runs on its own task, off the child's stream reader, because it may steer
/// that same child again.
pub(crate) async fn take_over(
    state: &AppState,
    responder_session_id: i64,
    end: TurnEnd,
) -> Result<Option<i64>, AppError> {
    match claim(&state.write_pool, responder_session_id).await? {
        Claim::Land(follow) => {
            let lead = follow.requester_session_id;
            let state = state.clone();
            tokio::spawn(async move { land(&state, follow, end).await });
            Ok(Some(lead))
        }
        // A turn that ends while the child lands (someone steered it) changes
        // nothing: the merge already running reports it.
        Claim::Landing(lead) => Ok(Some(lead)),
        Claim::None => Ok(None),
    }
}

enum Claim {
    Land(MergeFollow),
    Landing(i64),
    None,
}

async fn claim(pool: &sqlx::SqlitePool, responder_session_id: i64) -> Result<Claim, AppError> {
    let claimed = sqlx::query_as(
        "UPDATE agent_spawn_merge_follows SET status = 'landing'
         WHERE responder_session_id = ? AND status = 'working'
         RETURNING responder_session_id, requester_session_id, base_branch, attempts",
    )
    .bind(responder_session_id)
    .fetch_optional(pool)
    .await;
    if let Some(follow) = tolerate_missing_table(claimed)? {
        return Ok(Claim::Land(follow));
    }
    let landing = sqlx::query_scalar(
        "SELECT requester_session_id FROM agent_spawn_merge_follows
         WHERE responder_session_id = ? AND status = 'landing'",
    )
    .bind(responder_session_id)
    .fetch_optional(pool)
    .await;
    Ok(tolerate_missing_table(landing)?.map_or(Claim::None, Claim::Landing))
}

/// Partial test schemas without the table have no merge follows.
fn tolerate_missing_table<T: Default>(result: Result<T, sqlx::Error>) -> Result<T, AppError> {
    match result {
        Err(error) if missing_table(&error, TABLE) => Ok(T::default()),
        result => Ok(result?),
    }
}

async fn land(state: &AppState, follow: MergeFollow, end: TurnEnd) {
    if let Err(error) = land_turn(state, &follow, end).await {
        // The lead must still hear about this child, or it waits forever.
        let id = follow.responder_session_id;
        let line = format!("session {id}: NOT merged: CadencR could not land it: {error}");
        if let Err(error) = record(state, &follow, "failed", &line, None).await {
            tracing::error!(session_id = id, error = %error, "failed to settle a merge follow");
        }
    }
    report(state, follow.requester_session_id).await;
}

/// Sends `lead` its grouped report if nothing of it is still in flight. This
/// runs off any request, so a failed delivery has no caller to return to.
async fn report(state: &AppState, lead: i64) {
    if let Err(error) = flush(state, lead).await {
        tracing::error!(
            session_id = lead,
            error = %error,
            "failed to deliver the merge follow report"
        );
    }
}

async fn land_turn(state: &AppState, follow: &MergeFollow, end: TurnEnd) -> Result<(), AppError> {
    let worker = resolve_session_scope(&state.write_pool, follow.responder_session_id).await?;
    match end {
        TurnEnd::Failed(reason) => {
            let failed = failure(state, &worker, format!("its turn failed: {reason}")).await?;
            settle(state, follow, &worker, failed).await?;
            tokio::time::sleep(FAILURE_GRACE).await;
            Ok(())
        }
        TurnEnd::Completed => merge_or_send_back(state, follow, &worker).await,
    }
}

/// A merge CadencR could not make, and whether the child can fix it.
struct Refusal {
    target: String,
    problem: String,
    fixable: bool,
    settled: Settled,
}

async fn merge_or_send_back(
    state: &AppState,
    follow: &MergeFollow,
    worker: &SessionScope,
) -> Result<(), AppError> {
    let worker_said = latest_assistant_text(&state.read_pool, worker.session_id).await?;
    let refusal = match merge_when_free(state, worker).await {
        Ok(merged) if merged.merged => {
            let settled = Settled::merged(&merged, worker_said.as_deref());
            return settle(state, follow, worker, settled).await;
        }
        Ok(refused) => {
            let problem = merge_problem(&refused);
            Refusal {
                target: refused.target_branch,
                fixable: refused.conflict_files.is_some(),
                settled: Settled::Failed {
                    problem: problem.clone(),
                    branch: Some(refused.source_branch),
                    checkout: refused.checkout,
                },
                problem,
            }
        }
        Err(AppError::BadRequest(problem)) => Refusal {
            target: follow.base_branch.clone(),
            fixable: worker_can_fix(&problem),
            settled: failure(state, worker, problem.clone()).await?,
            problem,
        },
        Err(error) => return Err(error),
    };
    send_back_or_fail(state, follow, worker, refusal).await
}

async fn merge_when_free(
    state: &AppState,
    worker: &SessionScope,
) -> Result<MergeSessionResponse, AppError> {
    let mut retries = 0;
    loop {
        match merge(state, worker).await {
            Err(AppError::Conflict(_)) if retries < BUSY_RETRIES => {
                retries += 1;
                tokio::time::sleep(BUSY_PAUSE).await;
            }
            result => return result,
        }
    }
}

fn merge_problem(refused: &MergeSessionResponse) -> String {
    match (&refused.conflict_files, &refused.error) {
        (Some(files), _) => format!(
            "merging it into `{}` conflicts in {}",
            refused.target_branch,
            files.join(", ")
        ),
        (None, Some(error)) => error.clone(),
        (None, None) => "the merge was refused".to_string(),
    }
}

/// A refusal the child fixes in its own worktree: it committed nothing new
/// (`merge_feature_branch`), or left work uncommitted (`merge_session`'s
/// hint). A dirty base checkout or a bad branch is the lead's to handle.
fn worker_can_fix(problem: &str) -> bool {
    !problem.starts_with("target branch worktree")
        && (problem.contains("nothing to merge")
            || problem.contains("has uncommitted changes: commit them there"))
}

async fn send_back_or_fail(
    state: &AppState,
    follow: &MergeFollow,
    worker: &SessionScope,
    refusal: Refusal,
) -> Result<(), AppError> {
    if !refusal.fixable || follow.attempts >= MAX_FIX_ATTEMPTS {
        return settle(state, follow, worker, refusal.settled).await;
    }
    // Back to `working` before the request goes out, so the turn it starts
    // is claimed again when it ends.
    sqlx::query(
        "UPDATE agent_spawn_merge_follows SET status = 'working', attempts = attempts + 1
         WHERE responder_session_id = ? AND status = 'landing'",
    )
    .bind(follow.responder_session_id)
    .execute(&state.write_pool)
    .await?;
    let lead = resolve_session_scope(&state.write_pool, follow.requester_session_id).await?;
    let request = fix_request(&refusal.target, &refusal.problem);
    // The child's armed reply wait stays armed: its next turn end comes back here.
    deliver(
        state,
        &lead,
        worker,
        &request,
        FIX_NOTE,
        uuid::Uuid::new_v4(),
    )
    .await
}

fn fix_request(target: &str, problem: &str) -> String {
    format!(
        "CadencR could not merge your branch into `{target}`: {problem}. In your worktree, \
         commit any work left. {}",
        brief::merge_steps(target)
    )
}

/// A failed child's line, with the branch recorded for its worktree so the
/// lead can still land it.
async fn failure(
    state: &AppState,
    worker: &SessionScope,
    problem: String,
) -> Result<Settled, AppError> {
    let branch = recorded_feature_branch(&state.read_pool, worker.feature_id).await?;
    Ok(Settled::Failed {
        problem,
        branch,
        checkout: None,
    })
}

/// Settles `follow` as not merged because of `problem`; without its worker's
/// title and branch when they cannot be read, rather than leave it claimed.
async fn settle_failed(
    state: &AppState,
    follow: &MergeFollow,
    problem: &str,
) -> Result<(), AppError> {
    let described = async {
        let worker = resolve_session_scope(&state.write_pool, follow.responder_session_id).await?;
        let failed = failure(state, &worker, problem.to_string()).await?;
        settle(state, follow, &worker, failed).await
    };
    if let Err(error) = described.await {
        let id = follow.responder_session_id;
        let line = format!("session {id}: NOT merged: {problem} (and {error})");
        return record(state, follow, "failed", &line, None).await;
    }
    Ok(())
}

async fn settle(
    state: &AppState,
    follow: &MergeFollow,
    worker: &SessionScope,
    settled: Settled,
) -> Result<(), AppError> {
    let line = settled.line(worker);
    record(state, follow, settled.status(), &line, settled.checkout()).await
}

/// Records how a child settled and consumes the lead's armed reply waits on
/// it: the lead gets this child's result in the grouped report instead.
async fn record(
    state: &AppState,
    follow: &MergeFollow,
    status: &str,
    summary: &str,
    checkout: Option<&str>,
) -> Result<(), AppError> {
    let mut tx = state.write_pool.begin().await?;
    sqlx::query(
        "UPDATE agent_spawn_merge_follows
         SET status = ?, summary = ?, checkout = ?, settled_at = datetime('now')
         WHERE responder_session_id = ? AND status IN ('working', 'landing')",
    )
    .bind(status)
    .bind(summary)
    .bind(checkout)
    .bind(follow.responder_session_id)
    .execute(&mut *tx)
    .await?;
    consume_armed(
        &mut tx,
        follow.responder_session_id,
        follow.requester_session_id,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::migrate::{run_migrations, MigrationContext};

    pub(super) async fn state() -> (sqlx::SqlitePool, AppState) {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        run_migrations(&MigrationContext::pool_only(&pool))
            .await
            .unwrap();
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (7, 'Proj', '/tmp/proj');
             INSERT INTO features (id, project_id, title, status, type)
             VALUES (40, 7, 'Lead', 'active', 'ws-session'),
                    (41, 7, 'W1', 'active', 'ws-session'),
                    (42, 7, 'W2', 'active', 'ws-session');
             INSERT INTO feature_settings (feature_id, key, value)
             VALUES (41, 'worktree_branch', 'feature/w1');
             INSERT INTO agent_sessions (id, feature_id, agent_type, status, runtime_provider)
             VALUES (1, 40, 'session', 'paused', 'missing_provider'),
                    (2, 41, 'session', 'completed', 'missing_provider'),
                    (3, 42, 'session', 'completed', 'missing_provider');
             INSERT INTO agent_messages (id, session_id, role, content, message_type)
             VALUES (10, 2, 'user', 'W1', 'user_message'),
                    (11, 3, 'user', 'W2', 'user_message');
             INSERT INTO agent_session_reply_waits
             (requester_session_id, responder_session_id, request_message_id, kind, status)
             VALUES (1, 2, 10, 'spawn', 'armed'), (1, 3, 11, 'spawn', 'armed');",
        )
        .execute(&pool)
        .await
        .unwrap();
        for responder in [2, 3] {
            register(&pool, 1, responder, "main").await.unwrap();
        }
        (pool.clone(), AppState::with_pool(pool))
    }

    async fn landing(pool: &sqlx::SqlitePool, responder: i64) -> MergeFollow {
        match claim(pool, responder).await.unwrap() {
            Claim::Land(follow) => follow,
            _ => panic!("session {responder} is not working"),
        }
    }

    async fn worker(pool: &sqlx::SqlitePool, id: i64) -> SessionScope {
        resolve_session_scope(pool, id).await.unwrap()
    }

    pub(super) async fn reports(pool: &sqlx::SqlitePool) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = 1 AND content LIKE '<cadencr-reply%'",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn the_lead_gets_one_report_once_every_worker_settled() {
        let (pool, state) = state().await;
        let first = landing(&pool, 2).await;
        let w1 = worker(&pool, 2).await;
        let failed = failure(&state, &w1, "conflicts in api.ts".into())
            .await
            .unwrap();
        settle(&state, &first, &w1, failed).await.unwrap();
        flush(&state, 1).await.unwrap();
        assert!(reports(&pool).await.is_empty(), "W2 is still working");

        let second = landing(&pool, 3).await;
        flush(&state, 1).await.unwrap();
        assert!(reports(&pool).await.is_empty(), "W2 is still landing");
        let w2 = worker(&pool, 3).await;
        let failed = failure(&state, &w2, "its turn failed: x".into())
            .await
            .unwrap();
        settle(&state, &second, &w2, failed).await.unwrap();
        // No runtime in tests: the report is persisted, then its dispatch fails.
        let error = flush(&state, 1).await.unwrap_err();
        assert!(error.to_string().contains("runtime adapter unavailable"));
        let sent = reports(&pool).await;
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("CadencR merged 0 of 2"));
        assert!(sent[0]
            .contains("\"W1\" (session 2, branch `feature/w1`): NOT merged: conflicts in api.ts"));
        assert!(sent[0].contains("\"W2\" (session 3): NOT merged: its turn failed: x"));

        flush(&state, 1).await.unwrap();
        assert_eq!(reports(&pool).await.len(), 1, "a report is sent once");
        let armed: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_session_reply_waits WHERE status = 'armed'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            armed, 0,
            "the per-worker replies are consumed by the report"
        );
        let audits: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM mcp_tool_audit_log WHERE tool_name = 'project_reply_delivery'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(audits, 1, "the grouped report is audited");
    }

    #[tokio::test]
    async fn one_turn_end_claims_the_landing() {
        let (pool, state) = state().await;
        assert!(matches!(claim(&pool, 2).await.unwrap(), Claim::Land(_)));
        assert!(matches!(claim(&pool, 2).await.unwrap(), Claim::Landing(1)));
        assert!(matches!(claim(&pool, 1).await.unwrap(), Claim::None));
        assert_eq!(
            take_over(&state, 1, TurnEnd::Completed).await.unwrap(),
            None
        );
    }

    #[tokio::test]
    async fn settling_leaves_other_requesters_waits_armed() {
        let (pool, state) = state().await;
        sqlx::query(
            "INSERT INTO agent_session_reply_waits
             (requester_session_id, responder_session_id, request_message_id, kind, status)
             VALUES (3, 2, 10, 'message', 'armed')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let follow = landing(&pool, 2).await;
        record(&state, &follow, "failed", "x", None).await.unwrap();
        let armed: Vec<i64> = sqlx::query_scalar(
            "SELECT requester_session_id FROM agent_session_reply_waits
             WHERE responder_session_id = 2 AND status = 'armed'",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(armed, vec![3]);
    }

    #[test]
    fn merge_follow_needs_a_named_base() {
        assert_eq!(merge_follow_base(false, None).unwrap(), None);
        assert_eq!(
            merge_follow_base(true, Some("main")).unwrap().as_deref(),
            Some("main")
        );
        assert!(merge_follow_base(true, None).is_err());
    }

    #[test]
    fn only_the_childs_own_refusals_go_back_to_it() {
        assert!(worker_can_fix(
            "'w1' has no commits that aren't already in 'main' — nothing to merge"
        ));
        assert!(worker_can_fix(
            "x. Its worktree /w has uncommitted changes: commit them there, then merge again."
        ));
        assert!(!worker_can_fix(
            "target branch worktree has uncommitted changes"
        ));
        assert!(!worker_can_fix("target branch is invalid: x"));
    }

    #[test]
    fn fix_request_names_the_target_and_the_problem() {
        let request = fix_request("main", "merging it into `main` conflicts in src/api.ts");
        assert!(request.starts_with(
            "CadencR could not merge your branch into `main`: merging it into `main` conflicts"
        ));
        assert!(request.contains("`git merge main`"));
    }
}
