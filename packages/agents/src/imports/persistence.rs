use sqlx::{SqliteConnection, SqlitePool};

use cadencr_git::repository::{SETTING_WORKTREE_BRANCH, SETTING_WORKTREE_PATH};

use crate::adapter::{SavedConversation, SavedTranscript};
use crate::error::AppError;

use super::models::{
    ImportLocation, ImportLocationKind, ImportedRecord, SkipReason, SkippedRecord,
};
use super::types::{display_title, ImportedMessage};

/// Outcome of importing a single conversation.
pub enum ImportOutcome {
    Imported(ImportedRecord),
    Skipped(SkippedRecord),
}

pub(super) struct NewConversation<'a> {
    pub project_id: i64,
    pub provider: &'a str,
    pub location: &'a ImportLocation,
    /// The model of the next prompt. Saved messages only get the one their
    /// history names.
    pub next_model: Option<String>,
    pub transcript: SavedTranscript,
}

/// Save an imported conversation, unless Cadencr holds its session already,
/// in this project or another.
pub(super) async fn persist_conversation(
    write_pool: &SqlitePool,
    new: NewConversation<'_>,
) -> Result<ImportOutcome, AppError> {
    let NewConversation {
        project_id,
        provider,
        location,
        next_model,
        transcript: SavedTranscript {
            conversation,
            messages,
        },
    } = new;
    let mut tx = write_pool.begin().await?;
    if is_known(&mut tx, provider, &conversation.session_id).await? {
        return Ok(ImportOutcome::Skipped(SkippedRecord {
            source_session_id: conversation.session_id,
            reason: SkipReason::AlreadyImported,
        }));
    }
    let feature_id = insert_feature(
        &mut tx,
        project_id,
        provider,
        next_model.as_deref(),
        &conversation,
    )
    .await?;
    insert_worktree_settings(&mut tx, feature_id, location).await?;
    let session_id = insert_session(
        &mut tx,
        feature_id,
        provider,
        next_model.as_deref(),
        &conversation,
    )
    .await?;
    let model = conversation.model.as_deref();
    for message in &messages {
        insert_message(&mut tx, session_id, message, model).await?;
    }
    tx.commit().await?;
    Ok(ImportOutcome::Imported(ImportedRecord {
        source_session_id: conversation.session_id,
        feature_id,
    }))
}

/// Same rule as `listing::known_session_ids`, for one session.
async fn is_known(
    conn: &mut SqliteConnection,
    provider: &str,
    runtime_session_id: &str,
) -> Result<bool, AppError> {
    let known: bool = sqlx::query_scalar(
        "SELECT EXISTS (
             SELECT 1 FROM agent_sessions s
             WHERE s.runtime_provider = ?1
               AND (s.runtime_session_id = ?2 OR s.id IN (
                   SELECT session_id FROM session_runtime_ids WHERE runtime_session_id = ?2)))",
    )
    .bind(provider)
    .bind(runtime_session_id)
    .fetch_one(conn)
    .await?;
    Ok(known)
}

async fn insert_feature(
    conn: &mut SqliteConnection,
    project_id: i64,
    provider: &str,
    model: Option<&str>,
    conversation: &SavedConversation,
) -> Result<i64, AppError> {
    let inserted = sqlx::query(
        "INSERT INTO features (project_id, title, status, type, model_session, agent_runtime_session, uuid) VALUES (?, ?, 'active', 'ws-session', ?, ?, ?)",
    )
    .bind(project_id)
    .bind(display_title(conversation))
    .bind(model)
    .bind(provider)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .execute(conn)
    .await?;
    Ok(inserted.last_insert_rowid())
}

/// What a conversation started on an existing worktree records. The path and
/// the `ready` step make its next prompt run there as it is, without making a
/// worktree or running the setup commands. A detached worktree has no branch
/// to record, and so no mode, which would ask for one.
async fn insert_worktree_settings(
    conn: &mut SqliteConnection,
    feature_id: i64,
    location: &ImportLocation,
) -> Result<(), AppError> {
    if location.kind != ImportLocationKind::Worktree {
        return Ok(());
    }
    let branch = location.branch.as_deref();
    let settings = [
        (SETTING_WORKTREE_PATH, Some(location.path.as_str())),
        ("worktree_setup_step", Some("ready")),
        (SETTING_WORKTREE_BRANCH, branch),
        ("worktree_mode", branch.map(|_| "reuse")),
        ("worktree_reuse_branch", branch),
    ];
    for (key, value) in settings {
        let Some(value) = value else { continue };
        sqlx::query("INSERT INTO feature_settings (feature_id, key, value) VALUES (?, ?, ?)")
            .bind(feature_id)
            .bind(key)
            .bind(value)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

async fn insert_session(
    conn: &mut SqliteConnection,
    feature_id: i64,
    provider: &str,
    model: Option<&str>,
    conversation: &SavedConversation,
) -> Result<i64, AppError> {
    let ended_at = conversation.updated_at.as_deref();
    let inserted = sqlx::query(
        "INSERT INTO agent_sessions (feature_id, agent_type, runtime_provider, runtime_session_id, status, started_at, ended_at, model, uuid) VALUES (?, 'session', ?, ?, 'completed', ?, ?, ?, ?)",
    )
    .bind(feature_id)
    .bind(provider)
    .bind(&conversation.session_id)
    .bind(conversation.started_at.as_deref().or(ended_at))
    .bind(ended_at)
    .bind(model)
    .bind(crate::shared::cross_machine_id::new_uuid())
    .execute(conn)
    .await?;
    Ok(inserted.last_insert_rowid())
}

/// Insert one neutralized message into `agent_messages` for `session_id`,
/// applying the same role/type and model-fallback mapping the importer uses.
/// Shared by full-conversation import and the session-refresh append path so
/// both produce identical rows. Accepts a connection so callers can run it
/// inside their own transaction.
pub(crate) async fn insert_message(
    conn: &mut SqliteConnection,
    session_id: i64,
    msg: &ImportedMessage,
    conversation_model: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO agent_messages (session_id, role, content, message_type, tool_name, tool_use_id, parent_tool_use_id, model, message_uuid, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))",
    )
    .bind(session_id)
    .bind(&msg.role)
    .bind(&msg.content)
    .bind(persisted_message_type(msg))
    .bind(msg.tool_name.as_deref())
    .bind(msg.tool_use_id.as_deref())
    .bind(None::<&str>)
    .bind(message_model(msg, conversation_model))
    .bind((msg.role == "user").then(|| uuid::Uuid::new_v4().to_string()))
    .bind(msg.created_at.as_deref())
    .execute(conn)
    .await?;
    Ok(())
}

fn persisted_message_type(msg: &ImportedMessage) -> &str {
    if msg.role == "user" && msg.message_type == "text" {
        "user_message"
    } else {
        &msg.message_type
    }
}

fn message_model<'a>(
    msg: &'a ImportedMessage,
    conversation_model: Option<&'a str>,
) -> Option<&'a str> {
    let fallback = conversation_model.filter(|_| msg.role == "assistant");
    msg.model.as_deref().or(fallback)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_db::single_connection_pool;

    const PROJECT: i64 = 7;

    async fn setup_pool() -> SqlitePool {
        let pool = single_connection_pool().await;
        sqlx::query("INSERT INTO projects (id, name, path) VALUES (7, 'p', '/p'), (8, 'q', '/q')")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    fn message(role: &str, content: &str) -> ImportedMessage {
        ImportedMessage {
            role: role.to_string(),
            content: content.to_string(),
            message_type: "text".to_string(),
            tool_name: None,
            tool_use_id: None,
            model: None,
            created_at: Some("2026-05-27T12:00:05Z".to_string()),
        }
    }

    fn transcript(session_id: &str) -> SavedTranscript {
        SavedTranscript {
            conversation: SavedConversation::builder(session_id, "/p")
                .title("Imported\nfrom the CLI")
                .model("gpt-5.5")
                .started_at("2026-05-27T12:00:00Z")
                .updated_at("2026-05-27T12:00:05Z")
                .build(),
            messages: vec![message("user", "hello"), message("assistant", "done")],
        }
    }

    fn location(kind: ImportLocationKind, branch: Option<&str>) -> ImportLocation {
        ImportLocation {
            kind,
            path: "/wt/one".into(),
            branch: branch.map(String::from),
        }
    }

    async fn persist(
        pool: &SqlitePool,
        (project_id, provider): (i64, &str),
        location: &ImportLocation,
        session_id: &str,
    ) -> ImportOutcome {
        let new = NewConversation {
            project_id,
            provider,
            location,
            next_model: Some("gpt-5.5".into()),
            transcript: transcript(session_id),
        };
        persist_conversation(pool, new).await.unwrap()
    }

    #[tokio::test]
    async fn a_session_is_imported_once_per_provider_whatever_the_project() {
        let pool = setup_pool().await;
        let here = location(ImportLocationKind::Project, None);
        let imported = |outcome| matches!(outcome, ImportOutcome::Imported(_));
        assert!(imported(
            persist(&pool, (PROJECT, "codex_cli"), &here, "same").await
        ));
        assert!(imported(
            persist(&pool, (PROJECT, "opencode"), &here, "same").await
        ));
        for project in [PROJECT, 8] {
            assert!(matches!(
                persist(&pool, (project, "codex_cli"), &here, "same").await,
                ImportOutcome::Skipped(SkippedRecord {
                    reason: SkipReason::AlreadyImported,
                    ..
                })
            ));
        }
        // An earlier session of a conversation whose context was cut since.
        sqlx::query(
            "INSERT INTO session_runtime_ids (session_id, runtime_session_id) VALUES (1, 'earlier')",
        )
        .execute(&pool)
        .await
        .unwrap();
        assert!(!imported(
            persist(&pool, (8, "codex_cli"), &here, "earlier").await
        ));
        assert!(imported(
            persist(&pool, (8, "opencode"), &here, "earlier").await
        ));
    }

    #[tokio::test]
    async fn an_import_records_its_provider_model_dates_and_messages() {
        let pool = setup_pool().await;
        let here = location(ImportLocationKind::Project, None);
        persist(&pool, (PROJECT, "codex_cli"), &here, "s").await;

        let feature: (String, String, String) =
            sqlx::query_as("SELECT title, model_session, agent_runtime_session FROM features")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            feature,
            ("Imported".into(), "gpt-5.5".into(), "codex_cli".into())
        );
        let session: (String, String, String, String) = sqlx::query_as(
            "SELECT model, runtime_provider, started_at, ended_at FROM agent_sessions",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(
            session,
            (
                "gpt-5.5".into(),
                "codex_cli".into(),
                "2026-05-27T12:00:00Z".into(),
                "2026-05-27T12:00:05Z".into()
            )
        );
        let rows: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
            "SELECT message_type, model, message_uuid FROM agent_messages ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!((rows[0].0.as_str(), &rows[0].1), ("user_message", &None));
        let user_uuid = rows[0].2.as_deref().expect("user UUID");
        assert!(uuid::Uuid::parse_str(user_uuid).is_ok());
        assert_eq!(rows[1], ("text".into(), Some("gpt-5.5".into()), None));
        assert!(settings(&pool).await.is_empty());
    }

    async fn settings(pool: &SqlitePool) -> Vec<(String, String)> {
        sqlx::query_as("SELECT key, value FROM feature_settings ORDER BY key")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_worktree_conversation_is_attached_to_its_worktree() {
        let pool = setup_pool().await;
        let worktree = location(ImportLocationKind::Worktree, Some("feat/a"));
        persist(&pool, (PROJECT, "codex_cli"), &worktree, "s").await;
        let expected = [
            ("worktree_branch", "feat/a"),
            ("worktree_mode", "reuse"),
            ("worktree_path", "/wt/one"),
            ("worktree_reuse_branch", "feat/a"),
            ("worktree_setup_step", "ready"),
        ];
        assert_eq!(
            settings(&pool).await,
            expected.map(|(key, value)| (key.to_string(), value.to_string()))
        );
    }

    #[tokio::test]
    async fn a_detached_worktree_has_no_branch_to_record() {
        let pool = setup_pool().await;
        let detached = location(ImportLocationKind::Worktree, None);
        persist(&pool, (PROJECT, "codex_cli"), &detached, "s").await;
        let keys: Vec<_> = settings(&pool)
            .await
            .into_iter()
            .map(|(key, _)| key)
            .collect();
        assert_eq!(keys, ["worktree_path", "worktree_setup_step"]);
    }
}
