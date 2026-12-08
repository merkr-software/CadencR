//! The user prompts a Claude session's JSONL transcript recorded: what a
//! `--resume` of that session will remember. Read when the CLI died before
//! echoing a prompt Cadencr wrote to it, to tell a prompt it took in from one
//! it never did.

use chrono::{DateTime, Utc};
use serde_json::Value;

use super::jsonl_surgery::is_real_user_prompt;

/// Prompts recorded at or after `since`, oldest first. A line that does not
/// parse (the last one, half-written when the CLI was killed) is skipped:
/// skipping one can only make a prompt look not taken in when its line was
/// cut, which the CLI could not resume either.
pub(super) fn user_prompts_since(raw: &str, since: DateTime<Utc>) -> Vec<String> {
    raw.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|line| recorded_at(line).is_some_and(|at| at >= since))
        .filter_map(|line| prompt_text(&line))
        .collect()
}

fn recorded_at(line: &Value) -> Option<DateTime<Utc>> {
    let stamp = line.get("timestamp")?.as_str()?;
    DateTime::parse_from_rfc3339(stamp)
        .ok()
        .map(|at| at.with_timezone(&Utc))
}

/// A real user prompt, or one the CLI injected from its queue mid-turn.
fn prompt_text(line: &Value) -> Option<String> {
    if is_real_user_prompt(line) {
        return text_of(line.get("message")?.get("content")?);
    }
    let attachment = line.get("attachment")?;
    (attachment.get("type")?.as_str()? == "queued_command")
        .then(|| text_of(attachment.get("prompt")?))
        .flatten()
}

fn text_of(content: &Value) -> Option<String> {
    match content {
        Value::String(text) => Some(text.clone()),
        Value::Array(blocks) => {
            let text: Vec<&str> = blocks
                .iter()
                .filter(|block| block.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|block| block.get("text").and_then(Value::as_str))
                .collect();
            (!text.is_empty()).then(|| text.join("\n"))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(stamp: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(stamp)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn reads_prompts_and_queued_commands_since_the_given_time() {
        let lines = [
            json!({"type":"user","timestamp":"2026-12-08T10:00:00Z","message":{"content":"old"}}),
            json!({"type":"user","timestamp":"2026-12-08T10:05:00Z","message":{"content":"F1"}}),
            json!({"type":"user","timestamp":"2026-12-08T10:05:01Z",
                   "message":{"content":[{"type":"tool_result","content":"ok"}]}}),
            json!({"type":"assistant","timestamp":"2026-12-08T10:05:02Z","message":{"content":"hi"}}),
            json!({"type":"attachment","timestamp":"2026-12-08T10:05:03Z",
                   "attachment":{"type":"queued_command","prompt":"F2"}}),
            json!({"type":"user","timestamp":"2026-12-08T10:05:04Z",
                   "message":{"content":[{"type":"text","text":"F3"}]}}),
        ];
        let mut raw: String = lines.iter().map(|line| format!("{line}\n")).collect();
        raw.push_str(r#"{"type":"user","timestamp":"2026-12-08T10:05:05Z","mess"#);

        assert_eq!(
            user_prompts_since(&raw, at("2026-12-08T10:04:00Z")),
            vec!["F1", "F2", "F3"]
        );
    }
}
