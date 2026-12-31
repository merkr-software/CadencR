//! The drafts: provisional conversations whose composer holds something.

use std::future::Future;

use serde::Serialize;
use sqlx::{AssertSqlSafe, SqliteConnection, SqlitePool};
use utoipa::ToSchema;

use crate::error::AppError;
use crate::feature_events::FeatureEventAction;
use crate::features::repository::set_feature_setting;
use crate::state::ProjectsState;
use cadencr_base::settings_allowlist::{DRAFT_EXTRAS_KEY, DRAFT_PROMPT_KEY};

/// Characters of a draft's first line the list carries.
const PREVIEW_CHARS: usize = 200;

/// A provisional conversation shown in the list of drafts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct FeatureDraft {
    pub id: i64,
    pub project_id: i64,
    /// Empty unless it was given one ahead, by a plugin for instance.
    pub title: String,
    /// First line of its unsent text; empty when it only holds something else
    /// (an image, an excerpt, a ticket).
    pub preview: String,
    pub created_at: String,
}

/// Whether the conversation `f` holds something its user would miss: text, an
/// attachment, or the issue or pull request a plugin linked to it.
fn holds_content() -> String {
    format!(
        "(EXISTS (SELECT 1 FROM feature_settings held WHERE held.feature_id = f.id \
            AND held.key IN ('{DRAFT_PROMPT_KEY}', '{DRAFT_EXTRAS_KEY}') \
            AND TRIM(held.value, char(9, 10, 13, 32)) <> '') \
          OR EXISTS (SELECT 1 FROM draft_attachments a WHERE a.feature_id = f.id) \
          OR EXISTS (SELECT 1 FROM forge_conversations linked WHERE linked.feature_id = f.id))"
    )
}

type DraftRow = (i64, i64, String, String, Option<String>);

fn drafts_sql(filter: &str) -> String {
    format!(
        "SELECT f.id, f.project_id, f.title, COALESCE(f.created_at, datetime('now')), \
                (SELECT value FROM feature_settings \
                 WHERE feature_id = f.id AND key = '{DRAFT_PROMPT_KEY}') \
         FROM features f WHERE f.status = 'provisional' AND {filter} ORDER BY f.id DESC"
    )
}

impl From<DraftRow> for FeatureDraft {
    fn from((id, project_id, title, created_at, text): DraftRow) -> Self {
        Self {
            id,
            project_id,
            title,
            preview: preview(text.as_deref().unwrap_or_default()),
            created_at,
        }
    }
}

fn preview(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty());
    line.unwrap_or_default()
        .chars()
        .take(PREVIEW_CHARS)
        .collect()
}

/// Every draft, across all projects, the newest conversation first.
pub async fn list(pool: &SqlitePool) -> Result<Vec<FeatureDraft>, AppError> {
    let rows: Vec<DraftRow> = sqlx::query_as(AssertSqlSafe(drafts_sql(&holds_content())))
        .fetch_all(pool)
        .await?;
    Ok(rows.into_iter().map(FeatureDraft::from).collect())
}

/// Whether provisional conversation `id` holds nothing. `false` once attached
/// or deleted.
pub(super) async fn is_empty(conn: &mut SqliteConnection, id: i64) -> Result<bool, AppError> {
    let sql = format!(
        "SELECT EXISTS (SELECT 1 FROM features f \
         WHERE f.id = ? AND f.status = 'provisional' AND NOT {})",
        holds_content()
    );
    Ok(sqlx::query_scalar(AssertSqlSafe(sql))
        .bind(id)
        .fetch_one(conn)
        .await?)
}

/// What the list says of conversation `id`: `None` when it is not provisional,
/// `Some(None)` when it is but holds nothing.
async fn shown(pool: &SqlitePool, id: i64) -> Result<Option<Option<FeatureDraft>>, AppError> {
    let mut conn = pool.acquire().await?;
    let row: Option<DraftRow> = sqlx::query_as(AssertSqlSafe(drafts_sql("f.id = ?")))
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(row) = row else { return Ok(None) };
    let empty = is_empty(&mut conn, id).await?;
    Ok(Some((!empty).then(|| row.into())))
}

/// Save a setting of conversation `id`.
pub async fn save_setting(
    state: &ProjectsState,
    id: i64,
    key: &str,
    value: &str,
) -> Result<(), AppError> {
    let save = set_feature_setting(&state.write_pool, id, key, value);
    if key == DRAFT_PROMPT_KEY || key == DRAFT_EXTRAS_KEY {
        announcing(state, id, save).await
    } else {
        save.await
    }
}

/// Run `write`, which touches what conversation `id` holds, and tell every
/// client when it changes what the list of drafts shows of it.
pub(in crate::features) async fn announcing<T>(
    state: &ProjectsState,
    id: i64,
    write: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    let before = shown(&state.read_pool, id).await?;
    let written = write.await?;
    if before.is_some() && shown(&state.read_pool, id).await? != before {
        state
            .feature_events_tx
            .emit(id, None, FeatureEventAction::Draft);
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{pool, set};
    use super::*;
    use crate::state::ProjectsContext;

    #[tokio::test]
    async fn a_conversation_is_listed_while_its_composer_holds_something() {
        let pool = pool().await;
        assert!(list(&pool).await.unwrap().is_empty());
        set(&pool, 5, DRAFT_PROMPT_KEY, " \n\t").await;
        assert!(list(&pool).await.unwrap().is_empty(), "blank is empty");

        set(&pool, 5, DRAFT_PROMPT_KEY, "\n  Fix the login\nthen test").await;
        let drafts = list(&pool).await.unwrap();
        assert_eq!(drafts.len(), 1);
        assert_eq!((drafts[0].id, drafts[0].project_id), (5, 1));
        assert_eq!(drafts[0].preview, "Fix the login");

        // An excerpt alone has no text to show, but is not nothing.
        set(&pool, 5, DRAFT_PROMPT_KEY, "").await;
        set(&pool, 5, DRAFT_EXTRAS_KEY, "true").await;
        assert_eq!(list(&pool).await.unwrap()[0].preview, "");
        set(&pool, 5, DRAFT_EXTRAS_KEY, "").await;
        assert!(list(&pool).await.unwrap().is_empty());

        // Nor is the pull request a plugin linked.
        sqlx::query(
            "INSERT INTO forge_conversations (feature_id, kind, repository, number, purpose) \
             VALUES (5, 'pull', 'https://github.com/acme/repo', 7, 'review')",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(list(&pool).await.unwrap().len(), 1);
    }

    /// An attached conversation keeps its unsent text out of the drafts.
    #[tokio::test]
    async fn clients_are_told_only_when_the_list_changes() {
        let pool = pool().await;
        sqlx::query(
            "INSERT INTO features (id, project_id, title, status) VALUES (6, 1, 'S', 'active')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let state = ProjectsContext::quiet(pool.clone());
        let mut events = state.feature_events_tx.subscribe();
        let mut told = |expected: bool, why: &str| {
            assert_eq!(events.try_recv().is_ok(), expected, "{why}");
        };
        save_setting(&state, 6, DRAFT_PROMPT_KEY, "x")
            .await
            .unwrap();
        told(false, "attached");
        assert!(list(&pool).await.unwrap().is_empty());
        save_setting(&state, 5, DRAFT_PROMPT_KEY, "F")
            .await
            .unwrap();
        told(true, "appeared");
        save_setting(&state, 5, DRAFT_PROMPT_KEY, "F\nmore")
            .await
            .unwrap();
        told(false, "same first line");
        save_setting(&state, 5, "layout_state", "{}").await.unwrap();
        told(false, "another setting");
        save_setting(&state, 5, DRAFT_PROMPT_KEY, "").await.unwrap();
        told(true, "emptied");
    }
}
