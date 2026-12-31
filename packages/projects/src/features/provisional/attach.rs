//! The first prompt: the conversation joins its project, for good.

use axum::http::StatusCode;

use super::hold_project;
use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::features::models::FeatureStatus;
use crate::features::repository::next_session_title;
use crate::state::ProjectsState;

/// Attach conversation `id` to its project before its first prompt makes or
/// saves anything there. One already attached is left alone.
///
/// `expected` is the project the sender's composer showed. When another device
/// changed it meanwhile, the prompt is refused (409 `FEATURE_PROJECT_CHANGED`)
/// and the conversation stays as it is: an agent never starts in a folder its
/// user did not see. Whatever fails after this, the project no longer changes:
/// a worktree may have been made in it.
pub async fn attach(state: &ProjectsState, id: i64, expected: Option<i64>) -> Result<(), AppError> {
    let row: Option<(FeatureStatus, i64)> =
        sqlx::query_as("SELECT status, project_id FROM features WHERE id = ?")
            .bind(id)
            .fetch_optional(&state.read_pool)
            .await?;
    match row {
        // Deleted: whoever sends the prompt reports it.
        None => return Ok(()),
        Some((FeatureStatus::Provisional, _)) => {}
        Some((_, project_id)) => return ensure_expected(expected, project_id),
    }
    // Waits for a change under way, until the old project's agent is gone.
    let _held = hold_project(id).await;
    let mut tx = state.write_pool.begin().await?;
    let row: Option<(FeatureStatus, i64, String)> =
        sqlx::query_as("SELECT status, project_id, title FROM features WHERE id = ?")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((status, project_id, title)) = row else {
        return Ok(());
    };
    ensure_expected(expected, project_id)?;
    // Another device sent its own first prompt just before.
    if status != FeatureStatus::Provisional {
        return Ok(());
    }
    let title = if title.trim().is_empty() {
        next_session_title(&mut tx, project_id).await?
    } else {
        title
    };
    sqlx::query("UPDATE features SET status = 'active', title = ? WHERE id = ?")
        .bind(title)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    // It leaves the drafts and joins its project's list on every device.
    state
        .feature_events_tx
        .emit(id, Some(project_id), FeatureEventAction::Created);
    Ok(())
}

fn ensure_expected(expected: Option<i64>, actual: i64) -> Result<(), AppError> {
    if expected.is_none_or(|expected| expected == actual) {
        return Ok(());
    }
    Err(project_changed())
}

/// The refusal of a prompt whose sender still shows the previous project: its
/// client gives the text back and shows the new one.
pub fn project_changed() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        "FEATURE_PROJECT_CHANGED",
        "This conversation's project was changed on another device. \
         Check the project, then send again.",
    )
}

#[cfg(test)]
mod tests {
    use super::super::project::change_project;
    use super::super::test_support::{pool, row};
    use super::*;
    use crate::state::ProjectsContext;

    #[tokio::test]
    async fn the_first_prompt_attaches_once_and_numbers_it_for_its_final_project() {
        let pool = pool().await;
        sqlx::raw_sql(
            "INSERT INTO features (project_id, title, status) VALUES \
             (1, 'Session 9', 'active'), (2, 'Session 3', 'active')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = ProjectsContext::quiet(pool.clone());
        change_project(&state, 5, 2).await.unwrap();
        let mut events = state.feature_events_tx.subscribe();

        attach(&state, 5, Some(2)).await.unwrap();
        attach(&state, 5, None).await.unwrap();

        let attached = Some(("active".to_owned(), 2, "Session 4".to_owned()));
        assert_eq!(row(&pool, 5).await, attached);
        let event = events.try_recv().unwrap();
        assert!(matches!(event.action, FeatureEventAction::Created));
        assert_eq!((event.feature_id, event.project_id), (5, Some(2)));
        assert!(events.try_recv().is_err(), "announced once");
        let refused = change_project(&state, 5, 1).await.unwrap_err();
        assert_eq!(refused.code(), "FEATURE_PROJECT_FIXED");
        assert_eq!(row(&pool, 5).await, attached);
    }

    #[tokio::test]
    async fn a_prompt_written_for_another_project_attaches_nothing() {
        let pool = pool().await;
        let state = ProjectsContext::quiet(pool.clone());
        change_project(&state, 5, 2).await.unwrap();

        let refused = attach(&state, 5, Some(1)).await.unwrap_err();

        assert_eq!(refused.code(), "FEATURE_PROJECT_CHANGED");
        let kept = Some(("provisional".to_owned(), 2, String::new()));
        assert_eq!(row(&pool, 5).await, kept);
        // Nor does it follow a first prompt another device sent elsewhere.
        attach(&state, 5, Some(2)).await.unwrap();
        let refused = attach(&state, 5, Some(1)).await.unwrap_err();
        assert_eq!(refused.code(), "FEATURE_PROJECT_CHANGED");
    }

    /// A title given ahead (a plugin's) is kept, and one already deleted is
    /// left for the caller to report.
    #[tokio::test]
    async fn a_given_title_is_kept() {
        let pool = pool().await;
        sqlx::query("UPDATE features SET title = 'Review #7' WHERE id = 5")
            .execute(&pool)
            .await
            .unwrap();
        let state = ProjectsContext::quiet(pool.clone());
        attach(&state, 5, None).await.unwrap();
        assert_eq!(row(&pool, 5).await.unwrap().2, "Review #7");
        attach(&state, 999, Some(1)).await.unwrap();
    }

    /// Sent and changed at once, whichever wins: the conversation ends in the
    /// project its prompt was written for, or keeps no trace of that prompt.
    #[tokio::test]
    async fn a_change_and_a_first_prompt_never_mix() {
        for _ in 0..20 {
            let pool = pool().await;
            let state = ProjectsContext::quiet(pool.clone());
            let (changed, sent) =
                tokio::join!(change_project(&state, 5, 2), attach(&state, 5, Some(1)));
            let (status, project_id, _) = row(&pool, 5).await.unwrap();
            match (changed, sent) {
                (Ok(()), Err(refused)) => {
                    assert_eq!(refused.code(), "FEATURE_PROJECT_CHANGED");
                    assert_eq!((status.as_str(), project_id), ("provisional", 2));
                }
                (Err(refused), Ok(())) => {
                    assert_eq!(refused.code(), "FEATURE_PROJECT_FIXED");
                    assert_eq!((status.as_str(), project_id), ("active", 1));
                }
                (changed, sent) => panic!("one of them must lose: {changed:?} {sent:?}"),
            }
        }
    }
}
