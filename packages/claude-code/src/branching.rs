//! Claude Code's `SessionBranching` implementation: point-in-time transcript
//! surgery over the on-disk JSONL session file.
//!
//! `truncate_before` copies the prefix of a session's transcript up to the cut
//! point into a fresh `<new-uuid>.jsonl` (same projects dir of the session's
//! profile, so `--resume` finds it), rewriting `sessionId` so the new id is self-consistent. The original
//! session file is never modified, so fork leaves the source intact and rewind's
//! own DB swap is what makes the change visible.

use std::io::Write;
use std::path::{Path, PathBuf};

use async_trait::async_trait;
use serde_json::Value;

use super::{jsonl_surgery, ClaudeCodeAdapter};
use cadencr_agent_api::adapter::{
    BranchContext, BranchError, BranchResult, HistoryContext, SessionBranching,
};

impl ClaudeCodeAdapter {
    fn session_config_dir(&self, profile: Option<&str>) -> Result<PathBuf, BranchError> {
        (self.host.config_dir)(profile).map_err(BranchError::Unsupported)
    }
}

#[async_trait]
impl SessionBranching for ClaudeCodeAdapter {
    async fn truncate_before(&self, ctx: &BranchContext) -> Result<BranchResult, BranchError> {
        // The session's profile may keep its transcripts elsewhere
        // (`CLAUDE_CONFIG_DIR`): branch where `--resume` will look.
        let config_dir = self.session_config_dir(ctx.profile.as_deref())?;
        let dir = (self.host.transcripts_dir)(&config_dir, &ctx.cwd);
        let source = dir.join(format!("{}.jsonl", ctx.source_runtime_session_id));

        let raw = std::fs::read_to_string(&source).map_err(|e| {
            BranchError::Unsupported(format!(
                "transcript not readable ({}): {e}",
                source.display()
            ))
        })?;

        let lines = parse_lines(&raw)?;
        if lines.is_empty() || !jsonl_surgery::looks_like_transcript(&lines) {
            return Err(BranchError::Surgery(
                "transcript is empty or not a recognized Claude session file".to_string(),
            ));
        }

        let cut = jsonl_surgery::resolve_cut_index(
            &lines,
            ctx.cut_provider_uuid.as_deref(),
            ctx.cut_user_ordinal,
        )
        .ok_or_else(|| {
            BranchError::Surgery(format!(
                "could not locate cut point (ordinal {})",
                ctx.cut_user_ordinal
            ))
        })?;

        let new_id = uuid::Uuid::new_v4().to_string();
        let body = jsonl_surgery::rewrite_session_id(&lines[..cut], &new_id);
        let dest = dir.join(format!("{new_id}.jsonl"));
        write_atomic(&dest, &body).map_err(|e| {
            BranchError::Surgery(format!("could not write branched transcript: {e}"))
        })?;

        Ok(BranchResult {
            new_runtime_session_id: new_id,
        })
    }

    async fn check_profile(&self, profile: Option<&str>) -> Result<(), BranchError> {
        self.session_config_dir(profile).map(|_| ())
    }

    async fn recorded_user_prompts(
        &self,
        ctx: &HistoryContext,
        since: chrono::DateTime<chrono::Utc>,
    ) -> Result<Vec<String>, BranchError> {
        let config_dir = self.session_config_dir(ctx.profile.as_deref())?;
        let path = (self.host.transcripts_dir)(&config_dir, &ctx.cwd)
            .join(format!("{}.jsonl", ctx.runtime_session_id));
        // A missing file is no proof the CLI took nothing in: the transcript
        // may live under another path. Only a transcript read is an answer.
        let raw = tokio::fs::read_to_string(&path).await.map_err(|error| {
            BranchError::Unsupported(format!(
                "transcript not readable ({}): {error}",
                path.display()
            ))
        })?;
        Ok(super::prompt_history::user_prompts_since(&raw, since))
    }
}

/// Parse the JSONL, tolerating only a malformed *final* line (a transcript whose
/// last line was half-written when we read it). A malformed line anywhere before
/// the end means mid-file corruption: failing is safer than silently dropping
/// it, which would shift `cut_user_ordinal` and branch the wrong context.
fn parse_lines(raw: &str) -> Result<Vec<Value>, BranchError> {
    let raw_lines: Vec<&str> = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect();
    let mut parsed = Vec::with_capacity(raw_lines.len());
    for (idx, line) in raw_lines.iter().enumerate() {
        match serde_json::from_str::<Value>(line) {
            Ok(value) => parsed.push(value),
            Err(error) => {
                if idx == raw_lines.len() - 1 {
                    break; // a truncated tail line is expected; drop it
                }
                return Err(BranchError::Surgery(format!(
                    "malformed transcript at line {} of {}: {error}",
                    idx + 1,
                    raw_lines.len()
                )));
            }
        }
    }
    Ok(parsed)
}

/// Write `body` to `dest` atomically (temp file in the same dir + rename) so a
/// concurrent reader never sees a half-written transcript.
fn write_atomic(dest: &Path, body: &str) -> std::io::Result<()> {
    let dir = dest.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "destination has no parent dir",
        )
    })?;
    let tmp = dir.join(format!(
        ".cadencr-branch-{}.tmp",
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("x")
    ));
    {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(body.as_bytes())?;
        file.flush()?;
    }
    std::fs::rename(&tmp, dest)
}
