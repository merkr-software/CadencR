//! Another project for a conversation not started yet.

use axum::http::StatusCode;

use super::hold_for_change;
use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::features::models::FeatureStatus;
use crate::projects::service::ensure_project_exists;
use crate::state::ProjectsContext;

/// What was chosen for the previous project and means nothing in another: its
/// branches, how it places its conversations, the machine picked for it.
const PROJECT_SETTINGS: [&str; 6] = [
    "worktree_mode",
    "worktree_base_branch",
    "worktree_reuse_branch",
    "skip_worktree",
    "target_branch",
    crate::features::placement::PLACEMENT_SETTING_KEY,
];

/// Move the provisional conversation `id` to `project_id`, keeping its draft,
/// its model and its settings of its own. 409 `FEATURE_PROJECT_FIXED` once its
/// first prompt attached it.
///
/// Its session is closed with the agent warmed in the old folder, and the
/// worktree made ahead for it removed: clients open it again in the new one.
pub async fn change_project(
    state: &ProjectsContext,
    id: i64,
    project_id: i64,
) -> Result<(), AppError> {
    // Until the old session is gone, so a prompt sent meanwhile starts none of
    // its work from it.
    let _changing = hold_for_change(id).await;
    let mut tx = state.write_pool.begin().await?;
    let row: Option<(FeatureStatus, i64)> =
        sqlx::query_as("SELECT status, project_id FROM features WHERE id = ?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    match row {
        None => return Err(AppError::NotFound(format!("feature {id} not found"))),
        Some((FeatureStatus::Provisional, current)) if current == project_id => return Ok(()),
        Some((FeatureStatus::Provisional, _)) => {}
        Some(_) => {
            return Err(AppError::coded(
                StatusCode::CONFLICT,
                "FEATURE_PROJECT_FIXED",
                "This conversation has started: its project can no longer change.",
            ))
        }
    }
    ensure_project_exists(&mut *tx, project_id).await?;
    sqlx::query(
        "UPDATE features SET project_id = ?, \
         project_chosen_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?",
    )
    .bind(project_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    for key in PROJECT_SETTINGS {
        sqlx::query("DELETE FROM feature_settings WHERE feature_id = ? AND key = ?")
            .bind(id)
            .bind(key)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let retired = state.host.retire_runtime(id).await;
    state
        .feature_events_tx
        .emit(id, Some(project_id), FeatureEventAction::Draft);
    retired.map_err(|error| {
        AppError::internal(format!(
            "The project was changed, but closing the previous one's agent failed: {error}"
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{pool, row, set};
    use super::*;
    use crate::features::repository::get_feature_settings;

    #[tokio::test]
    async fn the_draft_follows_and_the_old_projects_choices_do_not() {
        let pool = pool().await;
        for (key, value) in [
            ("draft_prompt", "Fix the login"),
            ("model_session", "opus"),
            ("worktree_mode", "new"),
            ("worktree_base_branch", "develop"),
            ("placement", "{}"),
        ] {
            set(&pool, 5, key, value).await;
        }
        let state = ProjectsContext::quiet(pool.clone());
        let mut events = state.feature_events_tx.subscribe();

        change_project(&state, 5, 2).await.unwrap();

        let moved = Some(("provisional".to_owned(), 2, String::new()));
        assert_eq!(row(&pool, 5).await, moved);
        let mut kept: Vec<_> = get_feature_settings(&pool, 5)
            .await
            .unwrap()
            .into_iter()
            .map(|setting| setting.key)
            .collect();
        kept.sort();
        assert_eq!(kept, ["draft_prompt", "model_session"]);
        let event = events.try_recv().unwrap();
        assert!(matches!(event.action, FeatureEventAction::Draft));
        assert_eq!(event.project_id, Some(2));

        // Chosen again: nothing to change, nobody to tell.
        change_project(&state, 5, 2).await.unwrap();
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn an_unknown_project_or_conversation_changes_nothing() {
        let pool = pool().await;
        let state = ProjectsContext::quiet(pool.clone());
        assert!(change_project(&state, 5, 99).await.is_err());
        assert!(change_project(&state, 99, 2).await.is_err());
        assert_eq!(row(&pool, 5).await.unwrap().1, 1);
    }

    /// Emptied by a rewind, or created empty: it is in its project already.
    #[tokio::test]
    async fn an_empty_conversation_of_a_project_stays_there() {
        let pool = pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status) VALUES (6, 1, 'Session 1', 'active')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = ProjectsContext::quiet(pool.clone());
        let refused = change_project(&state, 6, 2).await.unwrap_err();
        assert_eq!(refused.code(), "FEATURE_PROJECT_FIXED");
        assert_eq!(row(&pool, 6).await.unwrap().1, 1);
    }
}
