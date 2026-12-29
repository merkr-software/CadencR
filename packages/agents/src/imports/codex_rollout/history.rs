//! Codex as a source of saved conversations.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use async_trait::async_trait;

use super::codex_sessions_dir;
use super::files::RolloutIndex;
use super::{header, transcript};
use crate::adapter::{
    AgentRuntimeAdapter, ConversationHistorySource, RuntimeError, SavedConversation,
    SavedTranscript,
};
use crate::codex_profiles;
use crate::imports::types::{read_blocking, read_error};
use crate::profile_read_error;
use crate::providers::{runtime_adapter, CODEX_PROVIDER_ID};
use crate::shared::{parallel_walk, path_rebase::same_folder};

pub struct CodexHistory;

#[async_trait]
impl ConversationHistorySource for CodexHistory {
    async fn list_conversations(
        &self,
        directories: &[PathBuf],
    ) -> Result<Vec<SavedConversation>, RuntimeError> {
        let directories: HashSet<PathBuf> = directories.iter().cloned().collect();
        read_blocking(move || match sessions_dir(None)? {
            Some(root) => list(&root, &directories),
            None => Ok(Vec::new()),
        })
        .await
    }

    async fn read_conversation(
        &self,
        profile: Option<&str>,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<SavedTranscript>, RuntimeError> {
        let profile = profile.map(ToOwned::to_owned);
        let cwd = cwd.to_path_buf();
        let session_id = session_id.to_owned();
        read_blocking(move || {
            let Some(root) = sessions_dir(profile.as_deref())? else {
                return Ok(None);
            };
            // Names a tool as a live transcript does.
            let adapter = runtime_adapter(CODEX_PROVIDER_ID)
                .ok_or_else(|| RuntimeError::Generic("Codex is unavailable".into()))?;
            read(&root, &cwd, &session_id, &*adapter)
        })
        .await
    }
}

/// Where the profile (none: the active one) keeps its rollouts.
fn sessions_dir(profile: Option<&str>) -> Result<Option<PathBuf>, RuntimeError> {
    if profile == Some("default") {
        return Ok(codex_sessions_dir());
    }
    let resolved = codex_profiles::resolve(profile).map_err(profile_read_error)?;
    Ok(resolved
        .filter(|resolved| resolved.profile.config_path.is_some())
        .and_then(|resolved| resolved.effective_home)
        .map(|home| home.join("sessions"))
        .or_else(codex_sessions_dir))
}

fn list(
    root: &Path,
    directories: &HashSet<PathBuf>,
) -> Result<Vec<SavedConversation>, RuntimeError> {
    let index = RolloutIndex::read(root).map_err(|error| read_error(root, &error))?;
    let files = index.current();
    Ok(parallel_walk::flat_map(&files, |file| {
        let row = header::read(&file.path, |cwd| directories.contains(Path::new(cwd)))
            .and_then(|header| match header.filter(|header| header.top_level) {
                Some(header) => transcript::summarize(&index, file, header),
                None => Ok(None),
            })
            // One unreadable file does not hide the others.
            .unwrap_or_else(|error| {
                tracing::warn!(file = %file.path.display(), %error, "skipping an unreadable Codex rollout");
                None
            });
        row.into_iter().collect()
    }))
}

fn read(
    root: &Path,
    cwd: &Path,
    session_id: &str,
    adapter: &dyn AgentRuntimeAdapter,
) -> Result<Option<SavedTranscript>, RuntimeError> {
    let index = RolloutIndex::read(root).map_err(|error| read_error(root, &error))?;
    let Some(file) = index.current_of(session_id) else {
        return Ok(None);
    };
    header::read(&file.path, |ran_in| same_folder(Path::new(ran_in), cwd))
        .and_then(|header| match header {
            Some(header) => transcript::read(&index, file, header, adapter),
            None => Ok(None),
        })
        .map_err(|error| read_error(&file.path, &error))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Home(tempfile::TempDir);

    impl Home {
        fn new() -> Self {
            Self(tempfile::tempdir().unwrap())
        }

        fn write(&self, name: &str, lines: &[&str]) {
            std::fs::write(
                self.0.path().join(format!("rollout-{name}.jsonl")),
                lines.join("\n"),
            )
            .unwrap();
        }

        fn write_compressed(&self, name: &str, lines: &[&str]) {
            let packed = zstd::encode_all(lines.join("\n").as_bytes(), 0).unwrap();
            let path = self.0.path().join(format!("rollout-{name}.jsonl.zst"));
            std::fs::write(path, packed).unwrap();
        }

        fn list(&self) -> Vec<SavedConversation> {
            let mut rows = list(self.0.path(), &HashSet::from([PathBuf::from("/repo")])).unwrap();
            rows.sort_by(|a, b| a.session_id.cmp(&b.session_id));
            rows
        }

        fn read(&self, id: &str) -> Option<SavedTranscript> {
            let adapter = runtime_adapter(CODEX_PROVIDER_ID).unwrap();
            read(self.0.path(), Path::new("/repo"), id, &*adapter).unwrap()
        }
    }

    const META: &str = r#"{"timestamp":"2026-05-27T12:00:00.000Z","type":"session_meta","payload":{"id":"a","cwd":"/repo","source":"cli","git":{"branch":"feat/a"}}}"#;

    fn user(text: &str) -> String {
        serde_json::json!({"timestamp":"2026-05-27T12:00:01.000Z","type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}}).to_string()
    }

    fn contents(transcript: &SavedTranscript) -> Vec<&str> {
        transcript
            .messages
            .iter()
            .map(|message| message.content.as_str())
            .collect()
    }

    #[test]
    fn a_conversation_is_listed_and_read_compressed_or_not() {
        let home = Home::new();
        let lines = [
            META,
            r#"{"timestamp":"2026-05-27T12:00:00.500Z","type":"turn_context","payload":{"model":"gpt-5.5"}}"#,
            &user("Build import"),
            r#"{"timestamp":"2026-05-27T12:00:02.000Z","type":"response_item","payload":{"type":"reasoning","summary":[{"type":"summary_text","text":"Think"}]}}"#,
            r#"{"timestamp":"2026-05-27T12:00:03.000Z","type":"response_item","item":{"item":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Done"}]}}}"#,
            r#"{"timestamp":"2026-05-27T12:00:04.000Z","type":"response_item","payload":{"type":"function_call","call_id":"call-1","name":"shell","arguments":"{\"cmd\":\"ls\"}"}}"#,
            r#"{"timestamp":"2026-05-27T12:00:05.000Z","type":"response_item","payload":{"type":"function_call_output","call_id":"call-1","output":"ok"}}"#,
        ];
        home.write("2026-05-27T12-00-00-a", &lines);
        home.write_compressed("2026-05-27T12-00-00-b", &lines);

        for row in home.list() {
            assert_eq!(row.title.as_deref(), Some("Build import"));
            assert_eq!(row.branch.as_deref(), Some("feat/a"));
            assert_eq!(row.cwd, Path::new("/repo"));
            let transcript = home.read(&row.session_id).unwrap();
            assert_eq!(transcript.conversation.title, row.title);
            assert_eq!(transcript.conversation.model.as_deref(), Some("gpt-5.5"));
            assert_eq!(
                transcript.conversation.updated_at.as_deref(),
                Some("2026-05-27T12:00:05.000Z")
            );
            assert_eq!(
                contents(&transcript),
                ["Build import", "Think", "Done", r#"{"cmd":"ls"}"#, "ok"]
            );
            let call = &transcript.messages[3];
            assert_eq!(call.tool_name.as_deref(), Some("Bash"));
            assert_eq!(call.tool_use_id.as_deref(), Some("call-1"));
        }
        assert_eq!(home.list().len(), 2);
    }

    #[test]
    fn conversations_the_user_did_not_start_are_left_out() {
        let home = Home::new();
        let meta = |cwd: &str, source: &str| {
            format!(
                r#"{{"type":"session_meta","payload":{{"id":"a","cwd":"{cwd}","source":{source}}}}}"#
            )
        };
        let prompt = user("Hello");
        let naming = user("Now name this session. User's first message: \"Fix it\".");
        let elsewhere = meta("/other", r#""cli""#);
        let sub_agent = meta("/repo", r#"{"subagent":{"other":"review"}}"#);
        home.write("2026-05-27T12-00-00-elsewhere", &[&elsewhere, &prompt]);
        home.write("2026-05-27T12-00-00-subagent", &[&sub_agent, &prompt]);
        home.write("2026-05-27T12-00-00-naming", &[META, &naming]);
        home.write("2026-05-27T12-00-00-empty", &[META]);
        home.write("2026-05-27T12-00-00-blank", &[]);
        home.write("2026-05-27T12-00-00-kept", &[META, &prompt]);

        let ids: Vec<_> = home.list().into_iter().map(|row| row.session_id).collect();
        assert_eq!(ids, ["kept"]);
        for unread in ["elsewhere", "naming", "empty", "blank", "missing"] {
            assert!(home.read(unread).is_none(), "{unread}");
        }
    }

    #[test]
    fn the_title_is_the_first_prompt_the_user_typed() {
        let home = Home::new();
        let context = r##"{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"# AGENTS.md instructions\n\n<INSTRUCTIONS>Rules</INSTRUCTIONS>"},{"type":"input_text","text":"<environment_context>\n  <cwd>/repo</cwd>\n</environment_context>"}]}}"##;
        let first = user("Fix permission prompts");
        let second = user("And test them");
        home.write("2026-05-27T12-00-00-a", &[META, context, &first, &second]);
        assert_eq!(
            home.list()[0].title.as_deref(),
            Some("Fix permission prompts")
        );
        assert_eq!(
            contents(&home.read("a").unwrap()),
            ["Fix permission prompts", "And test them"]
        );
    }

    #[test]
    fn a_reverted_thread_reads_its_shared_history_then_its_own() {
        let home = Home::new();
        let line = |ordinal: u32, text: &str| {
            let mut value: serde_json::Value = serde_json::from_str(&user(text)).unwrap();
            value["ordinal"] = ordinal.into();
            value.to_string()
        };
        let segment = |base: &str, end: u32| {
            format!(
                r#"{{"type":"session_meta","ordinal":0,"payload":{{"id":"a","cwd":"/repo","history_base":{{"thread_id":"{base}","end_ordinal_exclusive":{end}}}}}}}"#
            )
        };
        let (kept, dropped) = (line(1, "kept"), line(2, "dropped"));
        home.write_compressed("2026-05-27T12-00-00-a", &[META, &kept, &dropped]);
        let (first, second) = (line(1, "again"), line(2, "dropped too"));
        home.write_compressed(
            "2026-05-28T12-00-00-a_seg1",
            &[&segment("a", 2), &first, &second],
        );
        let last = line(1, "last");
        home.write("2026-05-29T12-00-00-a_seg2", &[&segment("seg1", 2), &last]);

        let rows = home.list();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title.as_deref(), Some("kept"));
        assert_eq!(
            contents(&home.read("a").unwrap()),
            ["kept", "again", "last"]
        );
    }

    #[test]
    fn tool_calls_keep_the_names_and_inputs_of_the_live_transcript() {
        let home = Home::new();
        home.write(
            "2026-05-27T12-00-00-a",
            &[
                META,
                r#"{"type":"response_item","payload":{"type":"function_call","namespace":"mcp__cadencr_project__","name":"project_read_session"}}"#,
                r#"{"type":"response_item","payload":{"type":"function_call","namespace":"multi_agent","name":"spawn_agent"}}"#,
                r#"{"type":"response_item","payload":{"type":"function_call","namespace":"external","name":"inspect"}}"#,
                r#"{"type":"response_item","payload":{"type":"function_call","name":""}}"#,
                r#"{"type":"response_item","payload":{"type":"custom_tool_call","call_id":"c1","name":"apply_patch","input":"*** Begin Patch"}}"#,
                r#"{"type":"response_item","payload":{"type":"custom_tool_call_output","call_id":"c1","output":[{"type":"input_text","text":"done"}]}}"#,
            ],
        );
        let transcript = home.read("a").unwrap();
        let names: Vec<_> = transcript
            .messages
            .iter()
            .take(4)
            .map(|message| message.tool_name.as_deref())
            .collect();
        assert_eq!(
            names,
            [
                Some("mcp__cadencr-project__project_read_session"),
                Some("Agent"),
                Some("external__inspect"),
                None,
            ]
        );
        let [.., call, output] = transcript.messages.as_slice() else {
            panic!("no custom tool call");
        };
        assert_eq!(call.content, r#"{"input":"*** Begin Patch"}"#);
        assert_eq!(output.content, "done");
        assert_eq!(output.tool_use_id, call.tool_use_id);
    }
}
