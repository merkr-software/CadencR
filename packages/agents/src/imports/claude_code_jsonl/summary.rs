//! A list row from the two ends of a transcript, which can weigh hundreds of
//! megabytes: the first prompt is at its start, the title and the last activity
//! near its end.

use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use super::{belongs_to, session_id_of, Facts};
use crate::adapter::SavedConversation;

/// Titles are written again as the conversation goes on: the last one is
/// within 35 KB of the end of every transcript measured.
const TAIL: u64 = 128 * 1024;
/// Past this, a conversation without a prompt is shown untitled.
const HEAD: u64 = 8 * 1024 * 1024;

/// The row of a transcript saved under the folder of `cwd`; `None` when it
/// holds no message, or is not a conversation the user started there.
pub(super) fn summarize(path: &Path, cwd: &Path) -> std::io::Result<Option<SavedConversation>> {
    let mut file = std::fs::File::open(path)?;
    let length = file.metadata()?.len();
    let mut facts = Facts::default();
    let mut has_messages = false;

    let mut head = BufReader::new(Read::by_ref(&mut file).take(HEAD));
    let mut line = Vec::new();
    let mut read = 0;
    while facts.first_user_text.is_none() || facts.cwd.is_none() {
        line.clear();
        match head.read_until(b'\n', &mut line)? {
            0 => break,
            count => read += count as u64,
        }
        if let Ok(value) = serde_json::from_slice::<Value>(&line) {
            has_messages |= !facts.read(&value).is_empty();
        }
    }
    if !has_messages && read >= length || !belongs_to(facts.cwd.as_deref(), cwd) {
        return Ok(None);
    }
    drop(head);
    read_tail(&mut file, length, read, &mut facts)?;
    Ok(facts.conversation(session_id_of(path), cwd))
}

/// Note what the last lines say, from `from` at the earliest. One huge line can
/// fill the tail: it grows until it holds a dated one.
fn read_tail(
    file: &mut std::fs::File,
    length: u64,
    from: u64,
    facts: &mut Facts,
) -> std::io::Result<()> {
    let mut size = TAIL;
    loop {
        let start = length.saturating_sub(size).max(from);
        file.seek(SeekFrom::Start(start))?;
        let mut tail = Vec::new();
        Read::by_ref(file)
            .take(length - start)
            .read_to_end(&mut tail)?;
        let mut dated = false;
        // The first line is cut, unless it follows the last one read: its rest
        // does not parse, and neither does a line still being written.
        for value in tail
            .split(|byte| *byte == b'\n')
            .filter_map(|line| serde_json::from_slice::<Value>(line).ok())
        {
            dated |= value.get("timestamp").is_some();
            facts.read(&value);
        }
        if dated || start == from {
            return Ok(());
        }
        size *= 8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::imports::claude_code_jsonl::parse_session_file;

    fn write(lines: &[String]) -> tempfile::NamedTempFile {
        let file = tempfile::Builder::new()
            .prefix("sid")
            .suffix(".jsonl")
            .tempfile()
            .unwrap();
        std::fs::write(file.path(), lines.join("\n") + "\n").unwrap();
        file
    }

    fn prompt(text: &str) -> String {
        serde_json::json!({
            "type": "user", "cwd": "/repo", "gitBranch": "feat/a",
            "timestamp": "2026-05-27T12:00:00Z",
            "message": {"role": "user", "content": text},
        })
        .to_string()
    }

    fn answer(size: usize) -> String {
        serde_json::json!({
            "type": "assistant", "cwd": "/repo/sub", "timestamp": "2026-05-27T13:00:00Z",
            "message": {"role": "assistant", "model": "claude", "content": [{"type": "text", "text": "x".repeat(size)}]},
        })
        .to_string()
    }

    fn row(lines: &[String]) -> Option<SavedConversation> {
        summarize(write(lines).path(), Path::new("/repo")).unwrap()
    }

    #[test]
    fn a_row_says_the_same_as_the_whole_transcript() {
        let title = r#"{"type":"ai-title","aiTitle":"Real title"}"#.to_string();
        for lines in [
            vec![prompt("hello"), answer(10)],
            vec![prompt("hello"), answer(10), title.clone()],
            vec![prompt("hello"), answer(3 * TAIL as usize), title.clone()],
            vec![prompt("hello"), title, answer(TAIL as usize / 2)],
        ] {
            let file = write(&lines);
            let cwd = Path::new("/repo");
            let whole = parse_session_file(file.path(), cwd).unwrap().unwrap();
            let expected = SavedConversation {
                model: None,
                ..whole.conversation
            };
            assert_eq!(summarize(file.path(), cwd).unwrap(), Some(expected));
        }
    }

    #[test]
    fn the_user_title_wins_over_the_generated_one() {
        let custom = r#"{"type":"custom-title","customTitle":"Mine"}"#.to_string();
        let generated = r#"{"type":"ai-title","aiTitle":"Theirs"}"#.to_string();
        let row = row(&[prompt("hello"), custom, generated]).unwrap();
        assert_eq!(row.title.as_deref(), Some("Mine"));
        assert_eq!(row.branch.as_deref(), Some("feat/a"));
    }

    #[test]
    fn conversations_the_user_did_not_start_are_left_out() {
        let naming = prompt("Now name this session. User's first message: \"x\"");
        let sidechain = prompt("hello").replacen('{', r#"{"isSidechain":true,"#, 1);
        let no_message = r#"{"type":"ai-title","aiTitle":"x"}"#.to_string();
        assert_eq!(row(&[naming, answer(1)]), None);
        assert_eq!(row(&[sidechain, answer(1)]), None);
        assert_eq!(row(&[no_message]), None);
        assert_eq!(row(&[]), None);
    }
}
