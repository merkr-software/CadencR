mod archive;
mod claim;
mod lifecycle;
mod mutations;
mod reads;
mod row;

pub use archive::{pause_for_archived_features, pause_for_features};
pub use claim::{
    claim_due, drop_claim, finish_run, record_check, record_manual_run, release_claim, revision,
    ClaimedSchedule, RunBy, RunClaim, RunOutcome,
};
pub use lifecycle::{delete, set_enabled, Deleted, Saved};
pub use mutations::{insert, insert_prepared, prepare, update, update_in_place};
pub(crate) use reads::require_row;
pub use reads::{get, list, ScheduleFilter};

#[cfg(test)]
pub(crate) mod test_support {
    use sqlx::SqlitePool;

    use super::super::models::{RecurrenceInput, SaveScheduleRequest, ScheduleTarget, TargetKind};
    use super::super::recurrence::RecurrenceKind;

    /// Migrated pool plus one project and one conversation, the two anchors
    /// every schedule needs.
    pub(crate) async fn fixture() -> (SqlitePool, i64, i64) {
        let pool = crate::shared::test_db::migrated_pool().await;
        let project_id: i64 =
            sqlx::query_scalar("INSERT INTO projects (name, path) VALUES (?, ?) RETURNING id")
                .bind("Proj")
                .bind("/tmp/proj")
                .fetch_one(&pool)
                .await
                .unwrap();
        let feature_id: i64 = sqlx::query_scalar(
            "INSERT INTO features (project_id, title) VALUES (?, ?) RETURNING id",
        )
        .bind(project_id)
        .bind("Conversation")
        .fetch_one(&pool)
        .await
        .unwrap();
        (pool, project_id, feature_id)
    }

    pub(crate) async fn project_folder(pool: &SqlitePool, project_id: i64) -> tempfile::TempDir {
        let repo = tempfile::tempdir().unwrap();
        sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
            .bind(repo.path().to_str().unwrap())
            .bind(project_id)
            .execute(pool)
            .await
            .unwrap();
        repo
    }

    pub(crate) fn once_into_conversation(feature_id: i64, run_at: &str) -> SaveScheduleRequest {
        SaveScheduleRequest {
            name: None,
            prompt: "ping".into(),
            target: ScheduleTarget {
                kind: TargetKind::Conversation,
                feature_id: Some(feature_id),
                action_id: None,
                project_id: None,
                provider: None,
                model: None,
                thinking_level: None,
                permission_mode: None,
                access_mode: None,
                profile: None,
                worktree_mode: None,
                reuse_branch: None,
                base_branch: None,
                node: None,
            },
            recurrence: RecurrenceInput {
                kind: RecurrenceKind::Once,
                run_at: Some(run_at.into()),
                interval_seconds: None,
                time_of_day: None,
                weekdays: None,
                day_of_month: None,
                timezone: Some("UTC".into()),
            },
            condition: None,
            enabled: None,
        }
    }

    pub(crate) fn daily_new_conversation(project_id: i64, time: &str) -> SaveScheduleRequest {
        SaveScheduleRequest {
            name: Some("Standup".into()),
            prompt: "summarise yesterday".into(),
            target: ScheduleTarget {
                kind: TargetKind::NewConversation,
                feature_id: None,
                action_id: None,
                project_id: Some(project_id),
                provider: None,
                model: None,
                thinking_level: None,
                permission_mode: None,
                access_mode: None,
                profile: None,
                worktree_mode: Some("skip".into()),
                reuse_branch: None,
                base_branch: None,
                node: None,
            },
            recurrence: RecurrenceInput {
                kind: RecurrenceKind::Daily,
                run_at: None,
                interval_seconds: None,
                time_of_day: Some(time.into()),
                weekdays: None,
                day_of_month: None,
                timezone: Some("UTC".into()),
            },
            condition: None,
            enabled: None,
        }
    }
}
