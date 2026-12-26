//! The schedules, with the service their runs go through.

use crate::app_state::AppState;
use cadencr_schedules::state::SchedulesContext;

impl AppState {
    /// The schedules, with the domains their runs go through.
    pub fn schedules_context(&self) -> SchedulesContext {
        SchedulesContext {
            state: self.schedules.clone(),
            projects: self.projects_context(),
            conversations: self.conversations_context(),
            mesh: self.mesh_context(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::schedules::repository::insert;
    use crate::domain::schedules::repository::test_support::{
        daily_new_conversation, project_folder,
    };
    use crate::domain::schedules::service::run_now;
    use cadencr_conversations::test_support::fixture;

    /// A run that fails after creating its conversation leaves none of it: not
    /// the row, nor the custom tabs a client that saw it already opened there.
    #[tokio::test]
    async fn a_failed_run_closes_the_tabs_of_the_conversation_it_takes_back() {
        let (pool, project_id, feature_id) = fixture().await;
        let _folder = project_folder(&pool, project_id).await;
        let state = AppState::with_pool(pool.clone());
        let mut body = daily_new_conversation(project_id, "09:00");
        body.target.provider = Some("claude_code".into());
        let schedule = insert(&pool, body).await.unwrap();
        sqlx::query(
            "CREATE TRIGGER no_session BEFORE INSERT ON agent_sessions
             BEGIN SELECT RAISE(ABORT, 'no session'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        let created = feature_id + 1;
        let tabs = &state.plugins.presence;
        tabs.renew("kept", "ports", feature_id).unwrap();
        tabs.renew("closed", "ports", created).unwrap();

        let mut events = state.schedules.events_tx.subscribe();
        let result = run_now(&state.schedules_context(), schedule.id)
            .await
            .unwrap();

        let error = result.error.unwrap();
        assert!(error.contains("no session"), "{error}");
        // The channel clients listen to is the one the run announces on.
        assert_eq!(events.try_recv().unwrap().schedule_id, schedule.id);
        let (left, last_id): (i64, i64) = sqlx::query_as(
            "SELECT (SELECT COUNT(*) FROM features),
                    (SELECT seq FROM sqlite_sequence WHERE name = 'features')",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!((left, last_id), (1, created), "created, then taken back");
        assert!(!tabs.is_open("ports", created));
        assert!(tabs.is_open("ports", feature_id));
    }
}
