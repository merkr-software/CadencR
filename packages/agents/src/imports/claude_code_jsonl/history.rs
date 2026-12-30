//! Claude Code as a source of saved conversations.

use std::path::{Path, PathBuf};

use async_trait::async_trait;

use super::{list_session_files, parse_session_file, summary::summarize};
use crate::adapter::{ConversationHistorySource, RuntimeError, SavedConversation, SavedTranscript};
use crate::claude_code::{config_dir_for_profile, transcripts_dir};
use crate::imports::types::{read_blocking, read_error};
use crate::profile_read_error;
use crate::shared::parallel_walk;

pub struct ClaudeCodeHistory;

#[async_trait]
impl ConversationHistorySource for ClaudeCodeHistory {
    async fn list_conversations(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let directories = directories.to_vec();
        read_blocking(move || {
            // Conversations to import become sessions of the active profile.
            let config_dir = config_dir_for_profile(None).map_err(profile_read_error)?;
            list(&config_dir, &directories)
        })
        .await
    }

    /// The profile may keep its transcripts in its own config dir.
    async fn read_conversation(
        &self,
        profile: Option<&str>,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        if !is_file_stem(session_id) {
            return Ok(None);
        }
        let config_dir = config_dir_for_profile(profile).map_err(profile_read_error)?;
        let cwd = cwd.to_path_buf();
        let name = format!("{session_id}.jsonl");
        read_blocking(move || {
            // Claude Code names its folder after the resolved path.
            let resolved = std::fs::canonicalize(&cwd).ok();
            for directory in resolved.into_iter().chain([cwd]) {
                let path = transcripts_dir(&config_dir, &directory).join(&name);
                match parse_session_file(&path, &directory) {
                    Ok(transcript) => return Ok(transcript),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(read_error(&path, &error)),
                }
            }
            Ok(None)
        })
        .await
    }
}

fn list(
    config_dir: &Path,
    directories: &[PathBuf],
) -> Result<Vec<SavedConversation>, RuntimeError> {
    let mut files = Vec::new();
    for directory in directories {
        let folder = transcripts_dir(config_dir, directory);
        let found = list_session_files(&folder).map_err(|error| read_error(&folder, &error))?;
        files.extend(found.into_iter().map(|path| (path, directory)));
    }
    Ok(parallel_walk::flat_map(&files, |(path, directory)| {
        // One unreadable file does not hide the others.
        let row = summarize(path, directory).unwrap_or_else(|error| {
            tracing::warn!(file = %path.display(), %error, "skipping an unreadable Claude Code transcript");
            None
        });
        row.into_iter().collect()
    }))
}

/// Session ids name files: one with a separator would leave the folder.
fn is_file_stem(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_env::{async_env_lock, EnvVarGuard};

    const PROMPT: &str = r#"{"type":"user","uuid":"u1","sessionId":"sid","timestamp":"2026-01-01T00:00:00Z","message":{"role":"user","content":"hello"}}"#;

    #[test]
    fn claude_session_ids_must_stay_file_stems() {
        assert!(is_file_stem("00000000-0000-4000-8000-000000000000"));
        for unsafe_id in ["../outside", "nested/session", ""] {
            assert!(!is_file_stem(unsafe_id));
        }
    }

    #[test]
    fn a_listing_keeps_to_the_folders_asked_for() {
        let config = tempfile::tempdir().unwrap();
        for (directory, name) in [("/repo", "a"), ("/wt/one", "b"), ("/other", "c")] {
            let folder = transcripts_dir(config.path(), Path::new(directory));
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join(format!("{name}.jsonl")), PROMPT).unwrap();
        }
        let asked = ["/repo", "/wt/one", "/no/transcript"].map(PathBuf::from);
        let mut rows: Vec<_> = list(config.path(), &asked)
            .unwrap()
            .into_iter()
            .map(|row| (row.session_id, row.cwd))
            .collect();
        rows.sort();
        assert_eq!(
            rows,
            [
                ("a".into(), asked[0].clone()),
                ("b".into(), asked[1].clone())
            ]
        );
    }

    /// The CLI sync re-reads a session's transcript where its profile keeps it.
    #[tokio::test]
    async fn a_claude_transcript_loads_from_the_profile_config_dir() {
        let _env = async_env_lock().lock().await;
        let home = tempfile::tempdir().unwrap();
        let _home = EnvVarGuard::set("HOME", home.path().to_str().unwrap());
        let _unset = EnvVarGuard::remove("CLAUDE_CONFIG_DIR");
        let config = tempfile::tempdir().unwrap();
        let env = std::collections::HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_string(),
            config.path().to_str().unwrap().to_string(),
        )]);
        crate::claude_code::profiles::upsert_profile("work", &env)
            .await
            .unwrap();
        let project = Path::new("/Users/test/profiled");
        let dir = transcripts_dir(config.path(), project);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("sid.jsonl"), PROMPT).unwrap();

        let read = |profile| ClaudeCodeHistory.read_conversation(profile, project, "sid");
        assert!(read(Some("work")).await.unwrap().is_some());
        assert!(read(None).await.unwrap().is_none());
    }
}
