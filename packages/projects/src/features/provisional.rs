//! A conversation whose first prompt was not sent yet.
//!
//! It exists as soon as its screen opens, so its composer, its agent and its
//! draft work as in any conversation, but in no list: its status is
//! `provisional`, and lists ask for `active` or `archived` ones. Its project
//! can still change ([`project`]); its first prompt attaches it for good
//! ([`attach()`]), before anything is made for that prompt. Only the list of
//! drafts ([`drafts`]) shows it, once its composer holds something; one left
//! empty is deleted ([`cleanup`]).
//!
//! "No message" says something else: a conversation rewound before its first
//! prompt, or forked from there, is empty and stays in its project.

pub mod attach;
pub mod cleanup;
pub mod drafts;
pub mod project;
pub mod routes;

use std::sync::{Arc, LazyLock};

use axum::http::StatusCode;
use sqlx::{QueryBuilder, Sqlite, SqliteConnection};
use tokio::sync::{OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock};

use crate::error::AppError;
use crate::shared::keyed_locks::KeyedLocks;

pub use attach::{attach, project_changed};

/// Read by whoever works from a provisional conversation's project (opening
/// its session, sending its first prompt), written by whoever changes it.
static PROJECT_LOCKS: LazyLock<KeyedLocks<i64, RwLock<()>>> = LazyLock::new(KeyedLocks::default);

async fn project_lock(feature_id: i64) -> Arc<RwLock<()>> {
    PROJECT_LOCKS.lock_for(&feature_id).await
}

/// Keep the conversation in its project while the guard lives. Take it before
/// reading that project, and never while holding the session's launch claim: a
/// change waits for that claim with this lock held.
pub async fn hold_project(feature_id: i64) -> OwnedRwLockReadGuard<()> {
    project_lock(feature_id).await.read_owned().await
}

async fn hold_for_change(feature_id: i64) -> OwnedRwLockWriteGuard<()> {
    project_lock(feature_id).await.write_owned().await
}

/// 409 `FEATURE_PROVISIONAL` when one of `ids` was not attached yet.
pub(super) async fn ensure_attached(
    conn: &mut SqliteConnection,
    ids: &[i64],
) -> Result<(), AppError> {
    // Below SQLite's conservative bind-parameter limit.
    for chunk in ids.chunks(500) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "SELECT EXISTS (SELECT 1 FROM features WHERE status = 'provisional' AND id IN (",
        );
        let mut separated = query.separated(", ");
        for id in chunk {
            separated.push_bind(id);
        }
        separated.push_unseparated("))");
        if query.build_query_scalar().fetch_one(&mut *conn).await? {
            return Err(AppError::coded(
                StatusCode::CONFLICT,
                "FEATURE_PROVISIONAL",
                "This conversation has not started yet. Send its first message, or delete it.",
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod test_support {
    use sqlx::SqlitePool;

    /// Projects 1 and 2, and the provisional conversation 5 of project 1 with
    /// its session 50.
    pub async fn pool() -> SqlitePool {
        let pool = crate::shared::test_db::migrated_pool().await;
        sqlx::raw_sql(
            "INSERT INTO projects (id, name, path) VALUES (1, 'P', '/tmp/p'), (2, 'Q', '/tmp/q'); \
             INSERT INTO features (id, project_id, title, status) VALUES (5, 1, '', 'provisional'); \
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (50, 5, 'claude_code')",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    pub async fn set(pool: &SqlitePool, id: i64, key: &str, value: &str) {
        crate::features::repository::set_feature_setting(pool, id, key, value)
            .await
            .unwrap();
    }

    /// Its status, project and title; `None` once deleted.
    pub async fn row(pool: &SqlitePool, id: i64) -> Option<(String, i64, String)> {
        sqlx::query_as("SELECT status, project_id, title FROM features WHERE id = ?")
            .bind(id)
            .fetch_optional(pool)
            .await
            .unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{pool, row};
    use crate::features::models::FeatureStatus;
    use crate::features::{repository, service};
    use crate::host::test_support::QuietHost;

    /// Project 1 holds an active and an archived conversation next to the
    /// provisional one, which carries what lists are built from.
    #[tokio::test]
    async fn no_list_shows_a_conversation_not_started_yet() {
        let pool = pool().await;
        sqlx::raw_sql(
            "UPDATE features SET title = 'Session 41', label = 'secret', is_pinned = 1 WHERE id = 5; \
             INSERT INTO features (id, project_id, title, status) VALUES \
             (6, 1, 'Session 1', 'active'), (7, 1, 'Session 2', 'archived')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ids = |features: Vec<crate::features::models::Feature>| {
            let mut ids: Vec<_> = features.into_iter().map(|feature| feature.id).collect();
            ids.sort_unstable();
            ids
        };
        let everything = repository::list_by_project(&pool, 1, true).await.unwrap();
        assert_eq!(ids(everything), [6, 7]);
        let active = repository::list_by_project(&pool, 1, false).await.unwrap();
        assert_eq!(ids(active), [6]);
        let archived = repository::list_archived_by_project(&pool, 1)
            .await
            .unwrap();
        assert_eq!(ids(archived), [7]);
        let pinned = repository::list_pinned(&pool).await.unwrap();
        assert!(pinned.is_empty());
        let recent = repository::list_recent(&pool, 10).await.unwrap();
        assert_eq!(ids(recent), [6]);
        assert_eq!(ids(repository::list_active(&pool).await.unwrap()), [6]);
        let busy = repository::filter_ids_by_project(&pool, 1, true, &[5, 6, 7])
            .await
            .unwrap();
        assert_eq!(busy, [6, 7]);
        let labels = repository::list_labels_by_project(&pool, 1).await.unwrap();
        assert!(labels.is_empty());
        // The screen that shows it reads it directly.
        let opened = repository::get_by_id(&pool, 5).await.unwrap().unwrap();
        assert_eq!(opened.status, FeatureStatus::Provisional);
    }

    /// Opening a new conversation says nothing of its project's activity.
    #[tokio::test]
    async fn it_does_not_move_its_project_up() {
        let pool = pool().await;
        sqlx::query("UPDATE projects SET created_at = datetime('now', '-1 day')")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO features (project_id, title, status, created_at) \
             VALUES (2, 'Session 1', 'active', datetime('now', '-1 hour'))",
        )
        .execute(&pool)
        .await
        .unwrap();
        let projects = crate::projects::repository::list_projects(&pool)
            .await
            .unwrap();
        assert_eq!(projects[0].id, 2);
    }

    #[tokio::test]
    async fn only_its_first_prompt_takes_it_out_of_the_drafts() {
        let pool = pool().await;
        for status in [FeatureStatus::Active, FeatureStatus::Archived] {
            let refused = service::update_status(&pool, 5, status, &QuietHost)
                .await
                .unwrap_err();
            assert_eq!(refused.code(), "FEATURE_PROVISIONAL");
        }
        let archived = service::archive_project_sessions(&pool, 1, &QuietHost)
            .await
            .unwrap();
        assert!(archived.0.archived_ids.is_empty());
        assert_eq!(row(&pool, 5).await.unwrap().0, "provisional");
        // And nothing sends an attached one back there.
        sqlx::query("UPDATE features SET status = 'active' WHERE id = 5")
            .execute(&pool)
            .await
            .unwrap();
        let back = service::update_status(&pool, 5, FeatureStatus::Provisional, &QuietHost).await;
        assert!(back.is_err());
    }

    #[tokio::test]
    async fn a_conversation_is_provisional_only_on_request() {
        let pool = pool().await;
        let create = |provisional| {
            let feature = service::NewFeature {
                project_id: 1,
                title: None,
                type_: None,
                worktree_mode: None,
                reuse_branch: None,
                base_branch: None,
                provisional,
            };
            service::create_new_feature(&pool, feature)
        };
        let asked = create(true).await.unwrap().id;
        let plain = create(false).await.unwrap().id;
        let provisional = Some(("provisional".to_owned(), 1, String::new()));
        assert_eq!(row(&pool, asked).await, provisional);
        let active = Some(("active".to_owned(), 1, "Session 1".to_owned()));
        assert_eq!(row(&pool, plain).await, active);
    }
}
