//! Keep a resumed OpenCode 2.x session in the folder it resumes in.
//!
//! 2.x refuses `session/resume` from any folder but the session's recorded one
//! ("does not belong to cwd"). Before a resume, a session recorded elsewhere is
//! moved through `POST /api/session/{id}/move`. OpenCode applies the move at
//! once when the recorded folder is gone (a renamed or moved project) and
//! otherwise queues it for the session's next turn, which a resume from the new
//! folder cannot reach: that case fails with an explanation rather than run the
//! agent in a folder the conversation left.
//!
//! Each `opencode api --standalone` call boots OpenCode on its database, so the
//! folder is first read from that database (read-only): a session already in
//! the conversation's folder resumes without one. The API stays the authority
//! whenever the session must move or the database cannot answer.

use std::path::Path;
use std::time::Duration;

use opencode_sdk_rs::StandaloneApi;
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{Connection, SqliteConnection};

use crate::domain::agents::adapter::RuntimeError;
use crate::shared::path_rebase::same_folder;

pub(super) async fn follow_session_to(
    api: &StandaloneApi,
    database: Option<&Path>,
    session_id: &str,
    cwd: &Path,
) -> Result<(), RuntimeError> {
    if let Some(database) = database {
        match recorded_directory(database, session_id).await {
            Ok(Some(recorded)) if same_folder(Path::new(&recorded), cwd) => return Ok(()),
            // Elsewhere or not found: the API reads it again and moves it.
            Ok(_) => {}
            Err(error) => tracing::debug!(
                %error,
                database = %database.display(),
                "OpenCode session folder unreadable from its database; asking its API"
            ),
        }
    }
    let recorded = api.session_directory(session_id).await.map_err(|error| {
        RuntimeError::new(format!(
            "could not read where OpenCode keeps session {session_id}: {error}"
        ))
    })?;
    if recorded.is_empty() || same_folder(Path::new(&recorded), cwd) {
        return Ok(());
    }
    let target = cwd.to_string_lossy();
    tracing::info!(session_id, from = %recorded, to = %target, "moving OpenCode session to the conversation folder");
    api.move_session(session_id, cwd).await.map_err(|error| {
        RuntimeError::new(format!(
            "OpenCode could not move session {session_id} from {recorded} to {target}: {error}"
        ))
    })?;
    let now = api.session_directory(session_id).await.map_err(|error| {
        RuntimeError::new(format!(
            "could not read where OpenCode moved session {session_id}: {error}"
        ))
    })?;
    if same_folder(Path::new(&now), cwd) {
        return Ok(());
    }
    Err(RuntimeError::new(format!(
        "OpenCode session {session_id} still belongs to {recorded}: OpenCode moves a session \
         whose folder still exists only on its next turn there"
    )))
}

/// The folder OpenCode records for `session_id`, when no workspace routes it
/// elsewhere.
async fn recorded_directory(
    database: &Path,
    session_id: &str,
) -> Result<Option<String>, sqlx::Error> {
    let options = SqliteConnectOptions::new()
        .filename(database)
        .read_only(true)
        .busy_timeout(Duration::from_millis(500))
        .pragma("query_only", "true");
    let mut connection = SqliteConnection::connect_with(&options).await?;
    let directory = sqlx::query_scalar(
        "SELECT directory FROM session_v2 WHERE id = ? AND workspace_id IS NULL",
    )
    .bind(session_id)
    .fetch_optional(&mut connection)
    .await;
    connection.close().await?;
    directory
}

#[cfg(test)]
#[cfg(unix)]
mod tests {
    use std::os::unix::fs::PermissionsExt;
    use std::path::Path;

    use opencode_sdk_rs::StandaloneApi;

    use super::follow_session_to;

    /// A fake `opencode api` whose session lives in `$DIR` (a file next to it
    /// that a move rewrites when `moves` is true).
    fn fake(dir: &Path, recorded: &str, moves: bool) -> StandaloneApi {
        std::fs::write(dir.join("location"), recorded).unwrap();
        let script = format!(
            r#"#!/bin/sh
here="$(dirname "$0")"
echo "$4 $6" >> "$here/calls"
case "$3 $4" in
  "POST "*/move) {move} ;;
  "GET "*) printf '{{"data":{{"location":{{"directory":"%s"}}}}}}' "$(cat "$here/location")" ;;
esac
"#,
            move = if moves {
                r#"echo "$6" | sed 's/.*"directory":"\([^"]*\)".*/\1/' | tr -d '\n' > "$here/location""#
            } else {
                "true"
            }
        );
        let binary = dir.join("opencode");
        std::fs::write(&binary, script).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
        StandaloneApi::new(binary, None)
    }

    #[tokio::test]
    async fn a_session_already_in_the_folder_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/new", true);
        follow_session_to(&api, None, "ses_1", Path::new("/repo/new"))
            .await
            .unwrap();
        let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
        assert!(!calls.contains("/move"), "{calls}");
    }

    #[tokio::test]
    async fn a_session_left_in_a_gone_folder_moves_to_the_conversation() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/old", true);
        follow_session_to(&api, None, "ses_1", Path::new("/repo/new"))
            .await
            .unwrap();
        let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
        assert!(
            calls.contains(r#"/api/session/ses_1/move {"directory":"/repo/new"}"#),
            "{calls}"
        );
    }

    #[tokio::test]
    async fn a_queued_move_fails_the_resume_with_an_explanation() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/old", false);
        let error = follow_session_to(&api, None, "ses_1", Path::new("/repo/new"))
            .await
            .unwrap_err();
        assert!(
            error.to_string().contains("still belongs to /repo/old"),
            "{error}"
        );
    }

    /// An OpenCode database holding `ses_1` in `directory`.
    async fn database(dir: &Path, directory: &str) -> std::path::PathBuf {
        use sqlx::sqlite::SqliteConnectOptions;
        use sqlx::{Connection, SqliteConnection};
        let path = dir.join("opencode.db");
        let options = SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true);
        let mut connection = SqliteConnection::connect_with(&options).await.unwrap();
        sqlx::query("CREATE TABLE session_v2 (id TEXT, directory TEXT, workspace_id TEXT)")
            .execute(&mut connection)
            .await
            .unwrap();
        sqlx::query("INSERT INTO session_v2 VALUES ('ses_1', ?, NULL)")
            .bind(directory)
            .execute(&mut connection)
            .await
            .unwrap();
        connection.close().await.unwrap();
        path
    }

    #[tokio::test]
    async fn a_session_the_database_keeps_in_the_folder_needs_no_api_call() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/old", true);
        let db = database(dir.path(), "/repo/new").await;
        follow_session_to(&api, Some(&db), "ses_1", Path::new("/repo/new"))
            .await
            .unwrap();
        assert!(!dir.path().join("calls").exists());
    }

    #[tokio::test]
    async fn a_session_the_database_keeps_elsewhere_still_moves_through_the_api() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/old", true);
        let db = database(dir.path(), "/repo/old").await;
        follow_session_to(&api, Some(&db), "ses_1", Path::new("/repo/new"))
            .await
            .unwrap();
        let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
        assert!(calls.contains("/api/session/ses_1/move"), "{calls}");
    }

    #[tokio::test]
    async fn an_unreadable_database_falls_back_to_the_api() {
        let dir = tempfile::tempdir().unwrap();
        let api = fake(dir.path(), "/repo/new", true);
        let missing = dir.path().join("missing.db");
        follow_session_to(&api, Some(&missing), "ses_1", Path::new("/repo/new"))
            .await
            .unwrap();
        let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
        assert!(!calls.contains("/move"), "{calls}");
        assert!(!missing.exists());
    }
}
