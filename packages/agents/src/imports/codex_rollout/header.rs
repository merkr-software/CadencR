//! The first line of a rollout: which thread, where it ran, and from what.

use std::path::Path;

use serde::Deserialize;
use serde_json::Value;

use super::files::open;

/// Holds the folder of any `session_meta` line, which comes before the long
/// instructions the line also carries.
const CWD_PROBE: usize = 4 * 1024;
const CWD_KEY: &[u8] = b"\"cwd\":";

#[derive(Debug, Deserialize)]
struct FirstLine {
    timestamp: Option<String>,
    payload: Option<Meta>,
}

#[derive(Debug, Deserialize)]
struct Meta {
    cwd: Option<String>,
    timestamp: Option<String>,
    source: Option<Value>,
    git: Option<GitMeta>,
    history_base: Option<HistoryBase>,
}

#[derive(Debug, Deserialize)]
struct GitMeta {
    branch: Option<String>,
}

/// The rollout a reverted or forked thread continues from, up to a line.
#[derive(Debug, Clone, Deserialize)]
pub(super) struct HistoryBase {
    pub thread_id: String,
    pub end_ordinal_exclusive: u64,
}

#[derive(Debug)]
pub(super) struct Header {
    pub cwd: String,
    pub started_at: Option<String>,
    pub branch: Option<String>,
    pub base: Option<HistoryBase>,
    /// Started by the user or a client, not by another agent.
    pub top_level: bool,
}

/// The header of the rollout, `None` when it has none or ran in a folder that
/// `wanted` refuses. The folder is read first, from the start of the line: a
/// Codex home holds thousands of conversations of other projects.
pub(super) fn read(path: &Path, wanted: impl Fn(&str) -> bool) -> std::io::Result<Option<Header>> {
    let mut reader = open(path)?;
    let mut line = vec![0; CWD_PROBE];
    let mut read = 0;
    while read < line.len() {
        match reader.read(&mut line[read..])? {
            0 => break,
            count => read += count,
        }
    }
    line.truncate(read);
    if probed_cwd(&line).is_some_and(|cwd| !wanted(&cwd)) {
        return Ok(None);
    }
    if !line.contains(&b'\n') {
        reader.read_until(b'\n', &mut line)?;
    }
    let first = line.split(|byte| *byte == b'\n').next().unwrap_or_default();
    Ok(parse(first).filter(|header| wanted(&header.cwd)))
}

fn probed_cwd(start: &[u8]) -> Option<String> {
    let at = start
        .windows(CWD_KEY.len())
        .position(|window| window == CWD_KEY)?;
    let value = &start[at + CWD_KEY.len()..];
    serde_json::Deserializer::from_slice(value)
        .into_iter::<String>()
        .next()?
        .ok()
}

fn parse(line: &[u8]) -> Option<Header> {
    // An empty or older file has no header: it names no folder to match.
    let first: FirstLine = serde_json::from_slice(line).ok()?;
    let meta = first.payload?;
    Some(Header {
        cwd: meta.cwd?,
        started_at: meta.timestamp.or(first.timestamp),
        branch: meta.git.and_then(|git| git.branch),
        base: meta.history_base,
        top_level: meta.source.as_ref().is_none_or(is_top_level),
    })
}

/// `"cli"`, `"vscode"`, `"exec"`… or `{"custom": …}` name a client;
/// `{"subagent": …}` and `{"internal": …}` are Codex's own.
fn is_top_level(source: &Value) -> bool {
    source
        .as_object()
        .is_none_or(|source| source.contains_key("custom"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(line: &str) -> Option<Header> {
        parse(line.as_bytes())
    }

    #[test]
    fn a_sub_agent_is_not_a_top_level_conversation() {
        let with_source = |source: &str| {
            header(&format!(
                r#"{{"type":"session_meta","payload":{{"id":"a","cwd":"/repo","source":{source}}}}}"#
            ))
            .unwrap()
            .top_level
        };
        assert!(with_source(r#""cli""#));
        assert!(with_source("null"));
        assert!(with_source(r#"{"custom":"my-client"}"#));
        assert!(!with_source(
            r#"{"subagent":{"thread_spawn":{"parent_thread_id":"p"}}}"#
        ));
        assert!(!with_source(r#"{"internal":"memory_consolidation"}"#));
    }

    #[test]
    fn a_long_first_line_is_read_whole_only_for_a_wanted_folder() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let line = format!(
            r#"{{"timestamp":"2026-05-27T12:00:00Z","type":"session_meta","payload":{{"id":"a","cwd":"/re\"po","base_instructions":{{"text":"{}"}},"git":{{"branch":"feat/a"}},"history_base":{{"thread_id":"b","end_ordinal_exclusive":7}}}}}}"#,
            "x".repeat(3 * CWD_PROBE)
        );
        std::fs::write(file.path(), format!("{line}\n{{}}\n")).unwrap();

        let found = read(file.path(), |cwd| cwd == "/re\"po").unwrap().unwrap();
        assert_eq!(found.branch.as_deref(), Some("feat/a"));
        assert_eq!(found.base.unwrap().end_ordinal_exclusive, 7);
        assert!(read(file.path(), |cwd| cwd == "/other").unwrap().is_none());
    }

    #[test]
    fn a_file_without_a_header_is_ignored() {
        let file = tempfile::NamedTempFile::new().unwrap();
        for content in ["", "\n", "not json\n", r#"{"id":"old-format"}"#] {
            std::fs::write(file.path(), content).unwrap();
            assert!(read(file.path(), |_| true).unwrap().is_none(), "{content}");
        }
    }
}
