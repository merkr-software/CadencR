//! The conversations `agy` saved on this machine, for the host to import.
//!
//! `agy` keeps one SQLite index of every conversation beside the transcripts
//! the connector already follows for subagents and prompt receipts. Both are
//! only read, and no `agy` process starts. The rules match what `session/list`
//! answers (checked with agy 1.6.5).

mod summaries;
mod transcript;

use std::path::{Path, PathBuf};

use cadencr_provider_sdk::{ConversationHistory, ProviderError, SavedConversation, SavedMessage};

use self::summaries::Summary;
use crate::events::{native_brain, parent_transcript};
use crate::{cli, mcp_inventory};

/// CadencR attaches its own servers to a session, so no native file names them.
const CADENCR_SERVERS: [&str; 3] = ["cadencr-browser", "cadencr-project", "cadencr-workspace"];

pub struct SavedConversations;

impl ConversationHistory for SavedConversations {
    fn list(&self, directories: &[PathBuf]) -> Result<Vec<SavedConversation>, ProviderError> {
        let brain = brain()?;
        let summaries = top_level(&brain)?;
        let directories: Vec<_> = directories.iter().map(|path| resolved(path)).collect();
        Ok(summaries
            .into_iter()
            .filter(|summary| directories.contains(&resolved(&summary.cwd)))
            .filter_map(|summary| describe(&brain, summary))
            .collect())
    }

    fn read(
        &self,
        cwd: &Path,
        session_id: &str,
    ) -> Result<Option<Vec<SavedMessage>>, ProviderError> {
        let brain = brain()?;
        let directory = resolved(cwd);
        let known = top_level(&brain)?
            .iter()
            .any(|summary| summary.id == session_id && resolved(&summary.cwd) == directory);
        let Some(path) = known
            .then(|| parent_transcript(&brain, session_id))
            .flatten()
            .filter(|path| path.exists())
        else {
            return Ok(None);
        };
        transcript::read(&path, session_id, &mcp_servers(cwd)).map(Some)
    }
}

/// `agy` and CadencR can name one folder differently, such as `/tmp` and
/// `/private/tmp` on macOS. A folder that is gone keeps its recorded path.
fn resolved(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_owned())
}

fn brain() -> Result<PathBuf, ProviderError> {
    native_brain(&[]).ok_or_else(|| {
        ProviderError::new("Antigravity's data directory is unknown: HOME is not an absolute path.")
    })
}

fn top_level(brain: &Path) -> Result<Vec<Summary>, ProviderError> {
    let index = brain.with_file_name("conversation_summaries.db");
    cli::runtime()?.block_on(summaries::top_level(&index))
}

/// `None` leaves out a conversation without a readable transcript: there is
/// nothing to import from it.
fn describe(brain: &Path, summary: Summary) -> Option<SavedConversation> {
    let outline = parent_transcript(brain, &summary.id)
        .ok_or_else(|| ProviderError::new("it has no transcript"))
        .and_then(|path| transcript::outline(&path));
    let outline = match outline {
        Ok(outline) => outline,
        Err(error) => {
            eprintln!("Skipped Antigravity conversation {}: {error}", summary.id);
            return None;
        }
    };
    Some(
        SavedConversation::builder(summary.id, summary.cwd)
            .maybe_title(summary.title)
            .maybe_model(outline.model)
            .maybe_started_at(outline.started_at)
            .maybe_updated_at(outline.updated_at.or(summary.modified_at))
            .build(),
    )
}

/// Names that separate the server from the tool in `mcp_<server>_<tool>`. A
/// server configured no more keeps the native tool name.
fn mcp_servers(cwd: &Path) -> Vec<String> {
    let configured = std::env::var_os("HOME")
        .map(PathBuf::from)
        .and_then(|home| match mcp_inventory::configured_servers(cwd, &home) {
            Ok(names) => names,
            Err(error) => {
                eprintln!("Could not read the native Antigravity MCP inventory: {error}");
                None
            }
        })
        .unwrap_or_default();
    let mut names: Vec<_> = CADENCR_SERVERS
        .into_iter()
        .map(str::to_owned)
        .chain(configured)
        .collect();
    names.sort_unstable();
    names.dedup();
    names
}
