//! Reopening a chat of the interactive CLI over ACP.
//!
//! `session/load` only looks in `acp-sessions/<id>/`, so it answers "not
//! found" for a chat. Both kinds share one store format and the ACP server
//! reads the folder at each load: a copy of the chat's store placed there, under
//! the same id, is replayed and continued with its context (checked live).
//!
//! The copy is made only when Cadencr reopens the chat, never by a listing.
//! The chat itself is left as it is: from then on, the terminal and Cadencr
//! each continue their own.

use std::path::{Path, PathBuf};

use cadencr_provider_sdk::ProviderError;
use serde_json::json;

use super::files::{is_plain_id, spellings, CursorHome, Sidecar, META_FILE, STORE_FILE};
use super::store::Store;

/// Make a saved chat loadable. Nothing happens for an ACP session, nor for an
/// unknown id, which `session/load` then refuses itself.
pub async fn prepare_session_load(id: &str, cwd: &Path) -> Result<(), ProviderError> {
    match CursorHome::from_env() {
        Some(home) => adopt_chat(&home, id, cwd).await,
        None => Ok(()),
    }
}

async fn adopt_chat(home: &CursorHome, id: &str, cwd: &Path) -> Result<(), ProviderError> {
    if !is_plain_id(id) {
        return Ok(());
    }
    let session = home.acp_sessions().join(id);
    if session.join(STORE_FILE).exists() {
        return Ok(());
    }
    let Some(chat) = find_chat(home, id, cwd)? else {
        return Ok(());
    };
    std::fs::create_dir_all(&session)?;
    // Complete before it takes its name: Cursor lists any folder with a store.
    let staging = tempfile::Builder::new()
        .prefix(".cadencr-")
        .tempdir_in(&session)?;
    let copy = staging.path().join(STORE_FILE);
    let mut store = Store::open(&chat).await?;
    store.copy_to(&copy).await?;
    let source = std::fs::metadata(chat.join(STORE_FILE))?;
    std::fs::set_permissions(&copy, source.permissions())?;
    let sidecar = Sidecar::read(&chat);
    let mut meta = json!({ "schemaVersion": 1, "cwd": cwd });
    if let Some(title) = sidecar.title.or(store.description.name.take()) {
        meta["title"] = json!(title);
    }
    std::fs::write(session.join(META_FILE), meta.to_string())?;
    std::fs::rename(&copy, session.join(STORE_FILE))?;
    Ok(())
}

/// The chat `id`, in `cwd`'s folder or, when the project moved since, in any.
fn find_chat(home: &CursorHome, id: &str, cwd: &Path) -> std::io::Result<Option<PathBuf>> {
    let is_chat = |folder: &PathBuf| folder.join(STORE_FILE).is_file();
    let here = spellings(cwd)
        .iter()
        .map(|spelling| home.chats_of(spelling).join(id))
        .find(is_chat);
    if here.is_some() {
        return Ok(here);
    }
    let folders = match std::fs::read_dir(home.all_chats()) {
        Ok(folders) => folders,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    for folder in folders {
        let chat = folder?.path().join(id);
        if is_chat(&chat) {
            return Ok(Some(chat));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::adopt_chat;
    use crate::cli::block_on;
    use crate::conversations::files::{CursorHome, Sidecar};
    use crate::conversations::fixtures::Conversation;
    use crate::conversations::{list, read};
    use sqlx::Connection;
    use std::path::Path;

    fn chat(id: &str) -> Conversation {
        let mut chat = Conversation::new(id).named("My chat");
        let answer = chat.assistant_text("Answer");
        chat.turn("Hi", &[answer]);
        chat
    }

    #[test]
    fn a_chat_becomes_a_session_under_the_same_id_and_stays_a_chat() {
        let root = tempfile::tempdir().unwrap();
        let (home, cwd) = (CursorHome::at(root.path()), Path::new("/repo"));
        block_on(async {
            let folder = home.chats_of(cwd).join("chat");
            // Still open in a terminal: its log must be part of the copy.
            let terminal = chat("chat").save(&folder).await;
            let before = std::fs::read(folder.join("store.db")).unwrap();
            let expected = read(&home, cwd, "chat").await?.unwrap();

            adopt_chat(&home, "chat", cwd).await?;

            let session = home.acp_sessions().join("chat");
            let mut names: Vec<_> = std::fs::read_dir(&session)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            names.sort();
            assert_eq!(names, ["meta.json", "store.db"]);
            let sidecar = Sidecar::read(&session);
            assert_eq!(sidecar.cwd.as_deref(), Some(cwd));
            assert_eq!(sidecar.title.as_deref(), Some("My chat"));
            assert_eq!(std::fs::read(folder.join("store.db")).unwrap(), before);
            drop(terminal.close().await);
            std::fs::remove_dir_all(&folder).unwrap();
            assert_eq!(read(&home, cwd, "chat").await?.unwrap(), expected);
            assert_eq!(list(&home, &[cwd.to_path_buf()]).await?.len(), 1);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn a_session_that_went_on_is_never_replaced() {
        let root = tempfile::tempdir().unwrap();
        let (home, cwd) = (CursorHome::at(root.path()), Path::new("/repo"));
        block_on(async {
            chat("chat")
                .save_settled(&home.chats_of(cwd).join("chat"))
                .await;
            adopt_chat(&home, "chat", cwd).await?;
            let store = home.acp_sessions().join("chat/store.db");
            std::fs::write(&store, b"continued in Cadencr").unwrap();
            adopt_chat(&home, "chat", cwd).await?;
            assert_eq!(std::fs::read(&store).unwrap(), b"continued in Cadencr");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn finds_the_chat_of_a_moved_project_and_ignores_unknown_ids() {
        let root = tempfile::tempdir().unwrap();
        let home = CursorHome::at(root.path());
        block_on(async {
            for id in ["unknown", "../chats"] {
                adopt_chat(&home, id, Path::new("/new")).await?;
            }
            assert!(!home.acp_sessions().exists());
            chat("chat")
                .save_settled(&home.chats_of(Path::new("/old")).join("chat"))
                .await;
            adopt_chat(&home, "chat", Path::new("/new")).await?;
            assert!(read(&home, Path::new("/new"), "chat").await?.is_some());
            Ok(())
        })
        .unwrap();
    }
}
