//! `conversations list|read`: the conversations Cursor saved on this machine.
//!
//! Cursor's files are read directly, never through the CLI: `session/list`
//! only knows the ACP sessions. Both kinds are listed, the chats of the
//! interactive CLI and the sessions of `agent acp`, without the sub-agents
//! Cursor saves next to the former. A listed id is the one `session/load`
//! takes: for a chat, `resume.rs` makes that true when it is reopened.
//!
//! The Cursor editor's own conversations are elsewhere and are not read.

mod files;
#[cfg(test)]
mod fixtures;
mod resume;
mod store;
mod tools;
mod transcript;
mod wire;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use cadencr_provider_sdk::{ConversationHistory, ProviderError, SavedConversation, SavedMessage};

use crate::cli::block_on;
use files::{is_plain_id, spellings, stores_in, CursorHome, Sidecar, STORE_FILE};
use store::Store;
use transcript::rfc3339;

pub use resume::prepare_session_load;

/// Longest title taken from a first prompt, as for the other providers.
const DERIVED_TITLE_CHARS: usize = 80;

pub struct CursorHistory;

impl ConversationHistory for CursorHistory {
    fn list(&self, directories: &[PathBuf]) -> Result<Vec<SavedConversation>, ProviderError> {
        match CursorHome::from_env() {
            Some(home) => block_on(list(&home, directories)),
            None => Ok(Vec::new()),
        }
    }

    fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<Vec<SavedMessage>>, ProviderError> {
        match CursorHome::from_env() {
            Some(home) => block_on(read(&home, cwd, session_id)),
            None => Ok(None),
        }
    }
}

async fn list(
    home: &CursorHome,
    directories: &[PathBuf],
) -> Result<Vec<SavedConversation>, ProviderError> {
    let sessions: Vec<_> = stores_in(&home.acp_sessions())?
        .into_iter()
        .map(|(id, folder)| {
            let sidecar = Sidecar::read(&folder);
            (id, folder, sidecar)
        })
        .collect();
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for directory in directories {
        let spellings = spellings(directory);
        // Sessions first: once reopened in Cadencr, a chat goes on in one.
        let mut stores: Vec<(String, PathBuf)> = sessions
            .iter()
            .filter(|(_, _, sidecar)| sidecar.ran_in(&spellings))
            .map(|(id, folder, _)| (id.clone(), folder.clone()))
            .collect();
        for spelling in &spellings {
            stores.extend(stores_in(&home.chats_of(spelling))?);
        }
        for (id, folder) in stores {
            if !seen.insert(id.clone()) {
                continue;
            }
            match summary(&id, directory, &folder).await {
                Ok(conversation) => found.extend(conversation),
                Err(error) => eprintln!("cursor connector: conversation {id} left out: {error}"),
            }
        }
    }
    Ok(found)
}

/// `None` for a sub-agent, or a conversation nothing was said in.
async fn summary(
    id: &str,
    directory: &Path,
    folder: &Path,
) -> Result<Option<SavedConversation>, ProviderError> {
    let mut store = Store::open(folder).await?;
    if store.description.is_subagent {
        return Ok(None);
    }
    let Some(outline) = transcript::outline(&mut store).await? else {
        return Ok(None);
    };
    let sidecar = Sidecar::read(folder);
    let title = sidecar
        .title
        .or_else(|| store.description.name.clone())
        .or_else(|| outline.first_prompt.as_deref().map(derived_title));
    let updated_at = outline.updated_at_ms.or(sidecar.updated_at_ms);
    Ok(Some(
        SavedConversation::builder(id, directory)
            .maybe_title(title)
            .maybe_started_at(store.description.created_at_ms.and_then(rfc3339))
            .maybe_updated_at(updated_at.and_then(rfc3339))
            .build(),
    ))
}

async fn read(
    home: &CursorHome,
    cwd: &Path,
    id: &str,
) -> Result<Option<Vec<SavedMessage>>, ProviderError> {
    let Some(folder) = locate(home, cwd, id) else {
        return Ok(None);
    };
    let mut store = Store::open(&folder).await?;
    if store.description.is_subagent {
        return Ok(None);
    }
    transcript::messages(&mut store).await.map(Some)
}

/// Same precedence as [`list`].
fn locate(home: &CursorHome, cwd: &Path, id: &str) -> Option<PathBuf> {
    if !is_plain_id(id) {
        return None;
    }
    let spellings = spellings(cwd);
    let session = home.acp_sessions().join(id);
    if session.join(STORE_FILE).is_file() && Sidecar::read(&session).ran_in(&spellings) {
        return Some(session);
    }
    spellings
        .iter()
        .map(|spelling| home.chats_of(spelling).join(id))
        .find(|chat| chat.join(STORE_FILE).is_file())
}

fn derived_title(prompt: &str) -> String {
    let line = prompt.trim().lines().next().unwrap_or_default().trim_end();
    if line.chars().count() <= DERIVED_TITLE_CHARS {
        return line.to_owned();
    }
    let start: String = line.chars().take(DERIVED_TITLE_CHARS - 1).collect();
    format!("{start}…")
}

#[cfg(test)]
mod tests {
    use super::files::CursorHome;
    use super::fixtures::{bytes, number, text, Conversation};
    use super::{derived_title, list, read};
    use crate::cli::block_on;
    use cadencr_provider_sdk::{ProviderError, SavedConversation};
    use serde_json::json;
    use sqlx::Connection;
    use std::path::{Path, PathBuf};
    use tempfile::TempDir;

    /// A Cursor folder and a project, on resolved paths.
    struct Machine {
        _root: TempDir,
        path: PathBuf,
        home: CursorHome,
        project: PathBuf,
    }

    impl Machine {
        fn new() -> Self {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().canonicalize().unwrap();
            let project = path.join("project");
            std::fs::create_dir(&project).unwrap();
            Self {
                _root: root,
                home: CursorHome::at(path.join("cursor")),
                path,
                project,
            }
        }

        fn chat(&self, id: &str) -> PathBuf {
            self.home.chats_of(&self.project).join(id)
        }

        fn session(&self, id: &str, cwd: &Path, title: Option<&str>) -> PathBuf {
            let folder = self.home.acp_sessions().join(id);
            std::fs::create_dir_all(&folder).unwrap();
            let meta = json!({ "schemaVersion": 1, "cwd": cwd, "title": title });
            std::fs::write(folder.join("meta.json"), meta.to_string()).unwrap();
            folder
        }

        async fn list(&self) -> Result<Vec<SavedConversation>, ProviderError> {
            list(&self.home, std::slice::from_ref(&self.project)).await
        }

        /// Every file under Cursor's folder, with its bytes.
        fn files(&self) -> Vec<(PathBuf, Vec<u8>)> {
            let mut files = Vec::new();
            let mut folders = vec![self.path.join("cursor")];
            while let Some(folder) = folders.pop() {
                for entry in std::fs::read_dir(folder).unwrap() {
                    let path = entry.unwrap().path();
                    if path.is_dir() {
                        folders.push(path);
                    } else {
                        let bytes = std::fs::read(&path).unwrap();
                        files.push((path, bytes));
                    }
                }
            }
            files.sort();
            files
        }
    }

    fn one_turn(id: &str, prompt: &str) -> Conversation {
        let mut conversation = Conversation::new(id);
        let answer = conversation.assistant_text("Answer");
        conversation.turn(prompt, &[answer]);
        conversation
    }

    fn ids(conversations: &[SavedConversation]) -> Vec<&str> {
        conversations
            .iter()
            .map(|found| found.session_id.as_str())
            .collect()
    }

    #[test]
    fn lists_chats_and_sessions_of_the_requested_folder_only() {
        let machine = Machine::new();
        block_on(async {
            one_turn("chat", "Fix the build\nplease")
                .save_settled(&machine.chat("chat"))
                .await;
            one_turn("sub", "Explore")
                .subagent()
                .save_settled(&machine.chat("sub"))
                .await;
            Conversation::new("empty")
                .save_settled(&machine.chat("empty"))
                .await;
            one_turn("acp", "Hi")
                .named("Name in the store")
                .save_settled(&machine.session("acp", &machine.project, Some("Session title")))
                .await;
            one_turn("elsewhere", "Hi")
                .save_settled(&machine.session("elsewhere", &machine.path, None))
                .await;
            let other = machine.home.chats_of(&machine.path).join("other");
            one_turn("other", "Hi").save_settled(&other).await;

            let found = machine.list().await?;
            assert_eq!(
                found,
                [
                    SavedConversation::builder("acp", &machine.project)
                        .title("Session title")
                        .started_at("2026-01-02T03:04:05.000Z")
                        .updated_at("2026-01-02T03:04:06.500Z")
                        .build(),
                    SavedConversation::builder("chat", &machine.project)
                        .title("Fix the build")
                        .started_at("2026-01-02T03:04:05.000Z")
                        .updated_at("2026-01-02T03:04:06.500Z")
                        .build(),
                ]
            );
            assert!(read(&machine.home, &machine.project, "sub")
                .await?
                .is_none());
            assert!(read(&machine.home, &machine.project, "elsewhere")
                .await?
                .is_none());
            assert!(read(&machine.home, &machine.project, "../chat")
                .await?
                .is_none());
            assert!(read(&machine.home, &machine.path, "elsewhere")
                .await?
                .is_some());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_folder_asked_twice_or_through_a_link_lists_once() {
        let machine = Machine::new();
        let link = machine.path.join("link");
        std::os::unix::fs::symlink(&machine.project, &link).unwrap();
        block_on(async {
            one_turn("chat", "Hi")
                .save_settled(&machine.chat("chat"))
                .await;
            let found = list(&machine.home, &[link.clone(), machine.project.clone()]).await?;
            assert_eq!(ids(&found), ["chat"]);
            assert_eq!(found[0].cwd, link);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn unreadable_conversations_do_not_hide_the_others() {
        let machine = Machine::new();
        block_on(async {
            one_turn("good", "Hi")
                .save_settled(&machine.chat("good"))
                .await;
            let garbage = machine.chat("garbage");
            std::fs::create_dir_all(&garbage).unwrap();
            std::fs::write(garbage.join("store.db"), b"not a database").unwrap();
            let empty_file = machine.chat("empty-file");
            std::fs::create_dir_all(&empty_file).unwrap();
            std::fs::write(empty_file.join("store.db"), b"").unwrap();
            let mut unknown = Conversation::new("unknown");
            let step = unknown.json(json!({ "a": "future format" }));
            unknown.turn("Hi", &[step]);
            unknown.save_settled(&machine.chat("unknown")).await;

            let found = machine.list().await?;
            assert!(ids(&found).contains(&"good"));
            assert!(!ids(&found).contains(&"garbage"));
            assert!(!ids(&found).contains(&"empty-file"));
            assert!(read(&machine.home, &machine.project, "garbage")
                .await
                .is_err());
            assert!(read(&machine.home, &machine.project, "unknown")
                .await
                .is_err());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reads_what_a_running_cursor_has_not_settled_and_changes_no_file() {
        let machine = Machine::new();
        block_on(async {
            one_turn("settled", "Hi")
                .save_settled(&machine.chat("settled"))
                .await;
            let running = one_turn("running", "Hi")
                .save(&machine.chat("running"))
                .await;
            let log = machine.chat("running").join("store.db-wal");
            assert!(std::fs::metadata(&log).unwrap().len() > 0);

            let before = machine.files();
            assert_eq!(ids(&machine.list().await?), ["running", "settled"]);
            for id in ["running", "settled"] {
                let messages = read(&machine.home, &machine.project, id).await?.unwrap();
                assert_eq!(messages.len(), 2, "{id}");
            }
            assert!(machine.files() == before, "Cursor's files changed");

            // A log left behind without its `-shm`, as after a crash.
            std::fs::remove_file(machine.chat("running").join("store.db-shm")).unwrap();
            assert_eq!(ids(&machine.list().await?), ["running", "settled"]);
            assert!(!machine.chat("running").join("store.db-shm").exists());
            drop(running.close().await);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_transcript_keeps_order_dates_and_tools() {
        let machine = Machine::new();
        block_on(async {
            let mut chat = Conversation::new("chat");
            let steps = [
                chat.thinking("Let me look"),
                chat.assistant_text("Reading"),
                chat.tool(8, "Read", json!({ "path": "a.rs" }), "fn main() {}"),
            ];
            chat.turn("Explain a.rs", &steps);
            // Cursor wrote this one: only its answer is part of the exchange.
            let answer = chat.assistant_text("The build ended");
            chat.turn_with(&[text(1, "<background done>"), number(5, 1)], &[answer]);
            // An older version, without a date, its text in a blob of its own.
            let long = chat.blob(b"A long prompt".to_vec());
            chat.turn_with(&[bytes(18, &long)], &[]);
            chat.save_settled(&machine.chat("chat")).await;

            let messages = read(&machine.home, &machine.project, "chat").await?.unwrap();
            let id = messages[4].tool_use_id.clone().unwrap();
            let at = |second: u32| format!("2026-01-02T03:04:{second:02}.000Z");
            assert_eq!(
                serde_json::to_value(&messages).unwrap(),
                json!([
                    { "role": "user", "kind": "text", "content": "Explain a.rs", "created_at": at(5) },
                    { "role": "assistant", "kind": "thinking", "content": "Let me look", "created_at": at(6) },
                    { "role": "assistant", "kind": "text", "content": "Reading", "created_at": at(7) },
                    { "role": "assistant", "kind": "tool_use", "content": "{\"path\":\"a.rs\"}",
                      "tool_name": "Read", "tool_use_id": id, "created_at": at(8) },
                    { "role": "assistant", "kind": "tool_result", "content": "fn main() {}",
                      "tool_use_id": id, "created_at": "2026-01-02T03:04:08.500Z" },
                    { "role": "assistant", "kind": "text", "content": "The build ended", "created_at": at(9) },
                    { "role": "user", "kind": "text", "content": "A long prompt" }
                ])
            );
            // The last turn has no date: the list says so rather than guess.
            assert_eq!(machine.list().await?[0].updated_at, None);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_shortened_tool_call_reads_from_its_original_step() {
        let machine = Machine::new();
        block_on(async {
            let mut chat = Conversation::new("chat");
            let original = chat.tool(1, "Shell", json!({ "command": "make" }), "built");
            let shortened = chat.truncated(&original);
            chat.turn("Build", &[shortened]);
            chat.save_settled(&machine.chat("chat")).await;
            let messages = read(&machine.home, &machine.project, "chat")
                .await?
                .unwrap();
            assert_eq!(messages[1].tool_name.as_deref(), Some("Bash"));
            assert_eq!(messages[2].content, "built");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_machine_without_cursor_has_no_conversation() {
        let machine = Machine::new();
        let found = block_on(async { machine.list().await }).unwrap();
        assert!(found.is_empty());
    }

    #[test]
    fn titles_from_a_prompt_fit_one_line() {
        assert_eq!(derived_title("\n first \nsecond"), "first");
        let title = derived_title(&"é".repeat(200));
        assert_eq!(title.chars().count(), 80);
        assert!(title.ends_with('…'));
    }
}
