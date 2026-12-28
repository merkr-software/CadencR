//! The rows of `forge_conversations` and `pull_request_findings`.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::model::{
    ConversationActivity, Finding, FindingSeverity, FindingStatus, ForgeConversation,
    ForgeConversationLink, NewFinding, Purpose, SubjectKind,
};
use crate::error::AppError;
use crate::state::ConversationsState;
use cadencr_git::forge::ThreadSide;

/// More than anyone reads: a page asks again when it needs older ones.
const MAX_CONVERSATIONS: i64 = 500;

/// Say what a conversation is about. Saying it again changes its purpose.
pub async fn link(pool: &SqlitePool, link: &ForgeConversationLink) -> Result<(), AppError> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM features WHERE id = ?)")
        .bind(link.feature_id)
        .fetch_one(pool)
        .await?;
    if !exists {
        return Err(AppError::NotFound(format!(
            "conversation {}",
            link.feature_id
        )));
    }
    sqlx::query(
        "INSERT INTO forge_conversations (feature_id, kind, repository, number, purpose) \
         VALUES (?, ?, ?, ?, ?) \
         ON CONFLICT (feature_id, kind, repository, number) DO UPDATE SET purpose = excluded.purpose",
    )
    .bind(link.feature_id)
    .bind(link.kind)
    .bind(&link.repository)
    .bind(link.number)
    .bind(link.purpose)
    .execute(pool)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct ConversationRow {
    feature_id: i64,
    project_id: i64,
    title: String,
    kind: SubjectKind,
    number: i64,
    purpose: Purpose,
    report: Option<String>,
    created_at: String,
    open_findings: i64,
    used: bool,
}

/// The conversations about the issues and pull requests of `repository`, most
/// recent first, archived ones left out.
pub async fn conversations(
    state: &ConversationsState,
    repository: &str,
) -> Result<Vec<ForgeConversation>, AppError> {
    let rows: Vec<ConversationRow> = sqlx::query_as(
        "SELECT c.feature_id, f.project_id, f.title, c.kind, c.number, c.purpose, c.report, \
                c.created_at, \
                (SELECT COUNT(*) FROM pull_request_findings p \
                 WHERE p.feature_id = c.feature_id AND p.repository = c.repository \
                   AND p.number = c.number AND p.status = 'open') AS open_findings, \
                EXISTS (SELECT 1 FROM agent_sessions s JOIN agent_messages m ON m.session_id = s.id \
                        WHERE s.feature_id = c.feature_id) AS used \
         FROM forge_conversations c JOIN features f ON f.id = c.feature_id \
         WHERE c.repository = ? AND f.status = 'active' \
         ORDER BY c.created_at DESC, c.feature_id DESC LIMIT ?",
    )
    .bind(repository)
    .bind(MAX_CONVERSATIONS)
    .fetch_all(&state.read_pool)
    .await?;
    let sessions: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT DISTINCT s.feature_id, s.id FROM agent_sessions s \
         JOIN forge_conversations c ON c.feature_id = s.feature_id WHERE c.repository = ?",
    )
    .bind(repository)
    .fetch_all(&state.read_pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let mut own = sessions
                .iter()
                .filter(|(feature, _)| *feature == row.feature_id)
                .map(|(_, session)| *session);
            let status = &state.session_status_tx;
            let activity = if own.clone().any(|id| status.is_waiting_on_gate(id)) {
                ConversationActivity::Waiting
            } else if own.any(|id| status.is_busy(id)) {
                ConversationActivity::Working
            } else if row.used {
                ConversationActivity::Idle
            } else {
                ConversationActivity::Draft
            };
            ForgeConversation {
                feature_id: row.feature_id,
                project_id: row.project_id,
                title: row.title,
                kind: row.kind,
                number: row.number,
                purpose: row.purpose,
                activity,
                report: row.report,
                open_findings: row.open_findings,
                created_at: row.created_at,
            }
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct FindingRow {
    id: i64,
    feature_id: Option<i64>,
    head_sha: String,
    path: String,
    line: i64,
    start_line: Option<i64>,
    side: String,
    severity: FindingSeverity,
    title: String,
    body: String,
    status: FindingStatus,
    created_at: String,
}

impl From<FindingRow> for Finding {
    fn from(row: FindingRow) -> Self {
        Self {
            id: row.id,
            feature_id: row.feature_id,
            head_sha: row.head_sha,
            path: row.path,
            line: row.line,
            start_line: row.start_line,
            side: if row.side == "old" {
                ThreadSide::Old
            } else {
                ThreadSide::New
            },
            severity: row.severity,
            title: row.title,
            body: row.body,
            status: row.status,
            created_at: row.created_at,
        }
    }
}

/// Every finding on a pull request, in the order they were reported.
pub async fn findings(
    pool: &SqlitePool,
    repository: &str,
    number: i64,
) -> Result<Vec<Finding>, AppError> {
    let rows: Vec<FindingRow> = sqlx::query_as(
        "SELECT id, feature_id, head_sha, path, line, start_line, side, severity, title, body, \
                status, created_at \
         FROM pull_request_findings WHERE repository = ? AND number = ? ORDER BY id",
    )
    .bind(repository)
    .bind(number)
    .fetch_all(pool)
    .await?;
    Ok(rows.into_iter().map(Finding::from).collect())
}

pub async fn set_finding_status(
    pool: &SqlitePool,
    number: i64,
    id: i64,
    status: FindingStatus,
) -> Result<(), AppError> {
    let changed =
        sqlx::query("UPDATE pull_request_findings SET status = ? WHERE id = ? AND number = ?")
            .bind(status)
            .bind(id)
            .bind(number)
            .execute(pool)
            .await?;
    if changed.rows_affected() == 0 {
        return Err(AppError::coded(
            StatusCode::NOT_FOUND,
            "PULLS_FINDING_NOT_FOUND",
            format!("finding {id} no longer exists"),
        ));
    }
    Ok(())
}

/// Store what a conversation found on a pull request, and link the two. One
/// that already said what it is there for keeps its purpose. A report replaces
/// the one before; findings add to those already there.
#[bon::builder]
pub async fn report_review(
    pool: &SqlitePool,
    feature_id: i64,
    repository: &str,
    number: i64,
    head_sha: &str,
    report: Option<&str>,
    findings: &[NewFinding],
) -> Result<(), AppError> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO forge_conversations (feature_id, kind, repository, number, purpose, report) \
         VALUES (?, 'pull', ?, ?, 'review', ?) \
         ON CONFLICT (feature_id, kind, repository, number) \
         DO UPDATE SET report = COALESCE(excluded.report, report)",
    )
    .bind(feature_id)
    .bind(repository)
    .bind(number)
    .bind(report)
    .execute(&mut *tx)
    .await?;
    for finding in findings {
        sqlx::query(
            "INSERT INTO pull_request_findings \
                 (feature_id, repository, number, head_sha, path, line, start_line, side, \
                  severity, title, body) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(feature_id)
        .bind(repository)
        .bind(number)
        .bind(head_sha)
        // Some agents write `./src/a.rs` for what the forge calls `src/a.rs`.
        .bind(finding.path.trim().trim_start_matches("./"))
        .bind(finding.line)
        .bind(finding.start_line)
        .bind(match finding.side {
            Some(ThreadSide::Old) => "old",
            Some(ThreadSide::New) | None => "new",
        })
        .bind(finding.severity)
        .bind(finding.title.trim())
        .bind(finding.body.trim())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_status::AgentStatus;
    use crate::state::ConversationsContext;
    use crate::visual_artifacts::test_support::visual_pool;

    const REPOSITORY: &str = "https://github.com/acme/repo";

    fn about(feature_id: i64, kind: SubjectKind, purpose: Purpose) -> ForgeConversationLink {
        ForgeConversationLink {
            feature_id,
            kind,
            repository: REPOSITORY.into(),
            number: 7,
            purpose,
        }
    }

    fn found(title: &str) -> NewFinding {
        NewFinding {
            path: "src/a.rs".into(),
            line: 3,
            start_line: None,
            side: None,
            severity: FindingSeverity::MustFix,
            title: title.into(),
            body: "Because.".into(),
        }
    }

    async fn report(pool: &SqlitePool, text: Option<&str>, findings: &[NewFinding]) {
        report_review()
            .pool(pool)
            .feature_id(42)
            .repository(REPOSITORY)
            .number(7)
            .head_sha(&"a".repeat(40))
            .maybe_report(text)
            .findings(findings)
            .call()
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_conversation_says_what_it_is_about_and_what_it_is_doing() {
        let state = ConversationsContext::quiet(visual_pool().await);
        let pool = &state.write_pool;
        link(pool, &about(42, SubjectKind::Issue, Purpose::Work))
            .await
            .unwrap();
        link(pool, &about(43, SubjectKind::Pull, Purpose::Review))
            .await
            .unwrap();
        let missing = link(pool, &about(999, SubjectKind::Pull, Purpose::Review)).await;
        assert!(matches!(missing, Err(AppError::NotFound(_))));

        let listed = conversations(&state, "https://github.com/Acme/Repo")
            .await
            .unwrap();
        let activity = |listed: &[ForgeConversation]| {
            let mut all: Vec<_> = listed.iter().map(|c| (c.feature_id, c.activity)).collect();
            all.sort_by_key(|(id, _)| *id);
            all
        };
        assert_eq!(
            activity(&listed),
            [
                (42, ConversationActivity::Draft),
                (43, ConversationActivity::Draft)
            ]
        );

        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content) VALUES (777, 'user', 'go')",
        )
        .execute(pool)
        .await
        .unwrap();
        state
            .session_status_tx
            .broadcast(778, 43, AgentStatus::Agent, None);
        let listed = conversations(&state, REPOSITORY).await.unwrap();
        assert_eq!(
            activity(&listed),
            [
                (42, ConversationActivity::Idle),
                (43, ConversationActivity::Working)
            ]
        );

        sqlx::query("UPDATE features SET status = 'archived' WHERE id = 42")
            .execute(pool)
            .await
            .unwrap();
        assert_eq!(conversations(&state, REPOSITORY).await.unwrap().len(), 1);
        assert!(conversations(&state, "https://github.com/acme/other")
            .await
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn findings_add_up_and_the_user_decides_on_each() {
        let state = ConversationsContext::quiet(visual_pool().await);
        let pool = &state.write_pool;
        link(pool, &about(42, SubjectKind::Pull, Purpose::Address))
            .await
            .unwrap();
        report(pool, Some("Risky"), &[found("One")]).await;
        report(pool, None, &[found("Two")]).await;

        let all = findings(pool, REPOSITORY, 7).await.unwrap();
        let titles: Vec<&str> = all.iter().map(|finding| finding.title.as_str()).collect();
        assert_eq!(titles, ["One", "Two"]);
        assert_eq!(all[0].side, ThreadSide::New);
        assert!(findings(pool, REPOSITORY, 8).await.unwrap().is_empty());

        let wrong_pr = set_finding_status(pool, 8, all[0].id, FindingStatus::Dismissed).await;
        assert_eq!(wrong_pr.unwrap_err().code(), "PULLS_FINDING_NOT_FOUND");

        set_finding_status(pool, 7, all[0].id, FindingStatus::Taken)
            .await
            .unwrap();
        let listed = conversations(&state, REPOSITORY).await.unwrap();
        assert_eq!(listed[0].open_findings, 1);
        assert_eq!(listed[0].purpose, Purpose::Address);
        assert_eq!(listed[0].report.as_deref(), Some("Risky"));

        let gone = set_finding_status(pool, 7, 999, FindingStatus::Dismissed).await;
        assert_eq!(gone.unwrap_err().code(), "PULLS_FINDING_NOT_FOUND");
    }
}
