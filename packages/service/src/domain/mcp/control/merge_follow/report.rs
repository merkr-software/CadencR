//! What the lead reads about its merge-followed workers: one line each, sent
//! together in a single `<cadencr-reply>` once all of them have settled.

use super::super::merge_session::MergeSessionResponse;
use super::super::reply_audit::record_reply_delivery_audit;
use super::super::reply_envelope::{build_reply_envelope, ReplyEnvelopeMetadata};
use super::super::requester_delivery::deliver_reply;
use super::super::scope::{resolve_session_scope, SessionScope};
use crate::domain::mcp::state::McpControlContext;
use crate::domain::sessions::repository::preview_snippet;
use crate::error::AppError;

/// The worker's own final words are kept to their first line, this long.
const WORKER_LINE_CHARS: usize = 200;

pub(super) enum Settled {
    Merged {
        branch: String,
        target: String,
        commit: Option<String>,
        checkout: Option<String>,
        worker_said: Option<String>,
    },
    Failed {
        problem: String,
        branch: Option<String>,
        /// Where the base branch is checked out, when the merge got that far.
        checkout: Option<String>,
    },
}

impl Settled {
    pub(super) fn merged(merged: &MergeSessionResponse, worker_said: Option<&str>) -> Self {
        Self::Merged {
            branch: merged.source_branch.clone(),
            target: merged.target_branch.clone(),
            commit: merged.merged_commit.clone(),
            checkout: merged.checkout.clone(),
            worker_said: worker_said.map(first_line),
        }
    }

    /// Where the base branch is checked out after this child's merge.
    pub(super) fn checkout(&self) -> Option<&str> {
        match self {
            Self::Merged { checkout, .. } | Self::Failed { checkout, .. } => checkout.as_deref(),
        }
    }

    pub(super) fn status(&self) -> &'static str {
        match self {
            Self::Merged { .. } => "merged",
            Self::Failed { .. } => "failed",
        }
    }

    /// The worker's line in the grouped report.
    pub(super) fn line(&self, worker: &SessionScope) -> String {
        let who = format!(
            "\"{}\" (session {}",
            worker.feature_title, worker.session_id
        );
        match self {
            Self::Merged {
                branch,
                target,
                commit,
                worker_said,
                ..
            } => {
                let at = commit
                    .as_deref()
                    .map(|commit| format!(" at {}", &commit[..commit.len().min(10)]))
                    .unwrap_or_default();
                let said = worker_said
                    .as_deref()
                    .map(|said| format!(" Worker: {said}"))
                    .unwrap_or_default();
                format!("{who}, branch `{branch}`): merged into `{target}`{at}.{said}")
            }
            Self::Failed {
                problem, branch, ..
            } => {
                let branch = branch
                    .as_deref()
                    .map(|branch| format!(", branch `{branch}`"))
                    .unwrap_or_default();
                format!("{who}{branch}): NOT merged: {problem}")
            }
        }
    }
}

fn first_line(text: &str) -> String {
    preview_snippet(
        text.trim().lines().next().unwrap_or_default(),
        WORKER_LINE_CHARS,
    )
}

/// `lines` holds, per worker, whether it merged and its settled line;
/// `checkout` is where the base branch is checked out, when known.
pub(super) fn report_body(lines: &[(bool, String)], checkout: Option<&str>) -> String {
    let merged = lines.iter().filter(|(merged, _)| *merged).count();
    let mut body = format!(
        "Every worker spawned with follow.merge has finished; CadencR merged {merged} of {}.",
        lines.len()
    );
    if let Some(checkout) = checkout {
        body.push_str(&format!(" The base branch is checked out in {checkout}."));
    }
    if merged < lines.len() {
        body.push_str(" Land each item NOT merged yourself (merge its branch or redo it).");
    }
    for (_, line) in lines {
        body.push_str("\n- ");
        body.push_str(line);
    }
    body
}

pub(super) fn envelope(last: &SessionScope, body: &str, lines: &[(bool, String)]) -> String {
    let all_merged = lines.iter().all(|(merged, _)| *merged);
    build_reply_envelope(
        ReplyEnvelopeMetadata {
            responder_session_id: last.session_id,
            responder_feature_id: last.feature_id,
            responder_feature_title: &last.feature_title,
            responder_project_id: last.project_id,
            request_message_id: None,
            link: "spawned",
            status: if all_merged { "completed" } else { "failed" },
        },
        body,
    )
}

#[derive(sqlx::FromRow)]
struct SettledRow {
    responder_session_id: i64,
    status: String,
    summary: Option<String>,
    checkout: Option<String>,
}

/// Delivers one grouped reply once none of the lead's merge-followed
/// children is still working or landing. The claim is one statement, so two
/// children settling at once cannot both report.
pub(super) async fn flush(
    state: &McpControlContext,
    requester_session_id: i64,
) -> Result<(), AppError> {
    let started_at = std::time::Instant::now();
    let mut rows: Vec<SettledRow> = sqlx::query_as(
        "UPDATE agent_spawn_merge_follows SET reported_at = datetime('now')
         WHERE requester_session_id = ?1 AND reported_at IS NULL
           AND status IN ('merged', 'failed')
           AND NOT EXISTS (
               SELECT 1 FROM agent_spawn_merge_follows
               WHERE requester_session_id = ?1 AND status IN ('working', 'landing')
           )
         RETURNING responder_session_id, status, summary, checkout",
    )
    .bind(requester_session_id)
    .fetch_all(&state.write_pool)
    .await?;
    let Some(last) = rows.iter().map(|row| row.responder_session_id).max() else {
        return Ok(());
    };
    rows.sort_by_key(|row| row.responder_session_id);
    let checkout = rows.iter().rev().find_map(|row| row.checkout.clone());
    let lines: Vec<(bool, String)> = rows
        .into_iter()
        .map(|row| (row.status == "merged", row.summary.unwrap_or_default()))
        .collect();
    let responder = resolve_session_scope(&state.write_pool, last).await?;
    let requester = resolve_session_scope(&state.write_pool, requester_session_id).await?;
    let envelope = envelope(
        &responder,
        &report_body(&lines, checkout.as_deref()),
        &lines,
    );
    let uuid = uuid::Uuid::new_v4();
    let delivery = deliver_reply(state, &responder, &requester, &envelope, uuid).await;
    let error = delivery.as_ref().err().map(ToString::to_string);
    record_reply_delivery_audit(
        state,
        &responder,
        &requester,
        &envelope,
        error.as_deref(),
        started_at,
    )
    .await?;
    delivery
}

#[cfg(test)]
mod tests {
    use super::*;

    fn worker() -> SessionScope {
        SessionScope {
            session_id: 12,
            feature_id: 3,
            feature_title: "W1 rate limiter".into(),
            project_id: 1,
            status: "idle".into(),
            pending_permission: None,
            pending_questions: None,
        }
    }

    #[test]
    fn merged_line_names_branch_commit_checkout_and_the_worker_first_line() {
        let settled = Settled::Merged {
            branch: "feature/w1".into(),
            target: "main".into(),
            commit: Some("0123456789abcdef".into()),
            checkout: Some("/repo".into()),
            worker_said: Some(first_line("abc123 tests pass\nmore detail")),
        };
        assert_eq!(settled.checkout(), Some("/repo"));
        assert_eq!(
            settled.line(&worker()),
            "\"W1 rate limiter\" (session 12, branch `feature/w1`): merged into `main` at \
             0123456789. Worker: abc123 tests pass"
        );
    }

    #[test]
    fn report_flags_items_left_for_the_lead() {
        let failed = Settled::Failed {
            problem: "conflicts in api.ts".into(),
            branch: None,
            checkout: None,
        }
        .line(&worker());
        assert_eq!(
            failed,
            "\"W1 rate limiter\" (session 12): NOT merged: conflicts in api.ts"
        );
        let lines = vec![(true, "a".to_string()), (false, failed)];
        let body = report_body(&lines, Some("/repo"));
        assert!(body.starts_with("Every worker spawned with follow.merge has finished; CadencR merged 1 of 2. The base branch is checked out in /repo. Land each item NOT merged"));
        assert!(envelope(&worker(), &body, &lines).contains("status=\"failed\""));
        let all = vec![(true, "a".to_string())];
        assert!(!report_body(&all, None).contains("NOT merged"));
        assert!(envelope(&worker(), "x", &all).contains("status=\"completed\""));
    }

    #[test]
    fn worker_line_is_cut_to_its_first_line() {
        let long = "x".repeat(WORKER_LINE_CHARS + 5);
        assert_eq!(first_line(&long).chars().count(), WORKER_LINE_CHARS + 1);
    }
}
