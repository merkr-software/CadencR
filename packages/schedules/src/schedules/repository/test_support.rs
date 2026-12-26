//! Schedules for the tests of everything that stores or runs one.

use sqlx::SqlitePool;

use super::insert;
use crate::schedules::models::{
    RecurrenceInput, SaveScheduleRequest, Schedule, ScheduleTarget, TargetKind,
};
use crate::schedules::recurrence::RecurrenceKind;

pub async fn project_folder(pool: &SqlitePool, project_id: i64) -> tempfile::TempDir {
    let repo = tempfile::tempdir().unwrap();
    sqlx::query("UPDATE projects SET path = ? WHERE id = ?")
        .bind(repo.path().to_str().unwrap())
        .bind(project_id)
        .execute(pool)
        .await
        .unwrap();
    repo
}

pub fn once_into_conversation(feature_id: i64, run_at: &str) -> SaveScheduleRequest {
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

pub fn daily_new_conversation(project_id: i64, time: &str) -> SaveScheduleRequest {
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

/// A stored daily schedule that runs on `node`: a paired machine's id, or `auto`.
pub async fn schedule_on(pool: &SqlitePool, project_id: i64, node: &str) -> Schedule {
    let mut body = daily_new_conversation(project_id, "09:00");
    body.target.node = Some(node.into());
    body.target.provider = Some("claude_code".into());
    insert(pool, body).await.unwrap()
}
