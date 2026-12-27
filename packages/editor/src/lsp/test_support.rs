//! Language server sessions, for the tests of everything that connects to one.

use std::path::PathBuf;

use super::registry::SessionSpec;
use super::spawn::ServerSpec;
use crate::state::EditorState;

impl EditorState {
    /// Reserves a session whose server is `command`, without arguments, in
    /// `folder`. Returns the id its socket connects with.
    pub async fn reserve_lsp_session(&self, folder: PathBuf, command: &str) -> String {
        self.lsp_sessions
            .reserve(SessionSpec {
                workspace_root: folder,
                language_id: "text".into(),
                server: ServerSpec {
                    command: command.into(),
                    args: vec![],
                    display_name: command.into(),
                    managed_revision: None,
                },
            })
            .await
    }
}
