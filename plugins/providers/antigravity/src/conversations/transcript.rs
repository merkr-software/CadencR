//! `transcript_full.jsonl`, one JSON record per step of a conversation.
//!
//! A `PLANNER_RESPONSE` holds what the model wrote and the tools it called.
//! The calls carry no ID: each one takes the next step, and the record of
//! that step is its result.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use cadencr_provider_sdk::{ProviderError, SavedMessage, SavedMessageKind, SavedMessageRole};
use chrono::DateTime;
use serde::Deserialize;
use serde_json::Value;

use crate::catalog::selector_id;
use crate::events::{extract_user_request_text, open_file, saved_call};

/// Enough for the last records of most transcripts, then for one with a long
/// result at its end.
const TAIL_BYTES: [u64; 2] = [64 * 1024, 2 * 1024 * 1024];

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Outline {
    pub(super) started_at: Option<String>,
    pub(super) updated_at: Option<String>,
    pub(super) model: Option<String>,
}

/// The fields an outline needs, without allocating the others.
#[derive(Deserialize)]
struct Header {
    created_at: Option<String>,
    model: Option<String>,
}

#[derive(Deserialize)]
struct Record {
    step_index: u64,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    source: String,
    content: Option<String>,
    thinking: Option<String>,
    error: Option<String>,
    model: Option<String>,
    created_at: Option<String>,
    tool_calls: Option<Vec<Call>>,
}

#[derive(Deserialize)]
struct Call {
    name: String,
    #[serde(default)]
    args: Value,
}

/// The dates and the last model, from both ends of the transcript.
pub(super) fn outline(path: &Path) -> Result<Outline, ProviderError> {
    let mut file = open_file(path)?;
    let mut first = Vec::new();
    BufReader::new(&file).read_until(b'\n', &mut first)?;
    let first: Header = serde_json::from_slice(&first)
        .map_err(|_| ProviderError::new("its transcript has an unknown format"))?;
    let mut outline = Outline {
        started_at: timestamp(first.created_at.as_deref()),
        ..Outline::default()
    };
    let len = file.metadata()?.len();
    for size in TAIL_BYTES {
        let start = len.saturating_sub(size);
        file.seek(SeekFrom::Start(start))?;
        let mut tail = Vec::new();
        (&file).take(size).read_to_end(&mut tail)?;
        // A tail can start inside a record, which then does not parse.
        let records = tail
            .split(|byte| *byte == b'\n')
            .rev()
            .filter_map(|line| serde_json::from_slice::<Header>(line).ok());
        for record in records {
            if outline.updated_at.is_none() {
                outline.updated_at = timestamp(record.created_at.as_deref());
            }
            if let Some(model) = record.model {
                outline.model = Some(selector_id(&model).to_owned());
                break;
            }
        }
        if start == 0 || outline.model.is_some() {
            break;
        }
    }
    Ok(outline)
}

pub(super) fn read(
    path: &Path,
    session_id: &str,
    servers: &[String],
) -> Result<Vec<SavedMessage>, ProviderError> {
    let mut lines = BufReader::new(open_file(path)?);
    let mut messages = Messages {
        session_id,
        servers,
        calls: HashMap::new(),
        saved: Vec::new(),
    };
    let mut unreadable = 0;
    let mut line = Vec::new();
    while lines.read_until(b'\n', &mut line)? > 0 {
        match serde_json::from_slice(&line) {
            Ok(record) => messages.push(record),
            // A running agent may still be writing the last record.
            Err(_) if !line.ends_with(b"\n") || line.trim_ascii().is_empty() => {}
            Err(_) => unreadable += 1,
        }
        line.clear();
    }
    if unreadable > 0 {
        if messages.saved.is_empty() {
            return Err(ProviderError::new(
                "The transcript of this Antigravity conversation has an unknown format.",
            ));
        }
        eprintln!(
            "Left out {unreadable} unreadable records of Antigravity conversation {session_id}"
        );
    }
    Ok(messages.saved)
}

struct Messages<'a> {
    session_id: &'a str,
    servers: &'a [String],
    /// Calls still without a result, by the step that will hold it.
    calls: HashMap<u64, String>,
    saved: Vec<SavedMessage>,
}

impl Messages<'_> {
    fn push(&mut self, record: Record) {
        match (record.kind.as_str(), record.source.as_str()) {
            ("USER_INPUT", "USER_EXPLICIT") => self.push_text(
                SavedMessageRole::User,
                SavedMessageKind::Text,
                extract_user_request_text(record.content.as_deref().unwrap_or_default(), false),
                &record,
            ),
            ("PLANNER_RESPONSE", _) => self.push_response(record),
            // Notices, checkpoints and reminders come from the system.
            (_, "MODEL") => self.push_result(record),
            _ => {}
        }
    }

    fn push_response(&mut self, record: Record) {
        for (kind, text) in [
            (SavedMessageKind::Thinking, &record.thinking),
            (SavedMessageKind::Text, &record.content),
        ] {
            let text = text.as_deref().unwrap_or_default();
            self.push_text(SavedMessageRole::Assistant, kind, text, &record);
        }
        let calls = record.tool_calls.unwrap_or_default();
        for (step, call) in (record.step_index + 1..).zip(calls) {
            let id = format!("{}:{step}", self.session_id);
            let (name, input) = saved_call(&call.name, call.args, self.servers);
            self.saved.push(
                SavedMessage::builder(
                    SavedMessageRole::Assistant,
                    SavedMessageKind::ToolUse,
                    input.to_string(),
                )
                .tool_name(name)
                .tool_use_id(id.clone())
                .maybe_model(record.model.as_deref().map(selector_id))
                .maybe_created_at(timestamp(record.created_at.as_deref()))
                .build(),
            );
            self.calls.insert(step, id);
        }
    }

    fn push_result(&mut self, record: Record) {
        let Some(id) = self.calls.remove(&record.step_index) else {
            return;
        };
        let output = match record.error.as_deref() {
            Some(error) if !error.is_empty() => error,
            _ => without_times(record.content.as_deref().unwrap_or_default()),
        };
        self.saved.push(
            SavedMessage::builder(
                SavedMessageRole::Assistant,
                SavedMessageKind::ToolResult,
                output,
            )
            .tool_use_id(id)
            .maybe_created_at(timestamp(record.created_at.as_deref()))
            .build(),
        );
    }

    fn push_text(
        &mut self,
        role: SavedMessageRole,
        kind: SavedMessageKind,
        text: &str,
        record: &Record,
    ) {
        if text.trim().is_empty() {
            return;
        }
        self.saved.push(
            SavedMessage::builder(role, kind, text)
                .maybe_model(record.model.as_deref().map(selector_id))
                .maybe_created_at(timestamp(record.created_at.as_deref()))
                .build(),
        );
    }
}

/// `agy` starts a saved result with the times of the call, sometimes twice.
fn without_times(mut content: &str) -> &str {
    while let Some((line, rest)) = content.split_once('\n') {
        let time = ["Created At: ", "Completed At: "]
            .into_iter()
            .find_map(|label| line.strip_prefix(label));
        if timestamp(time).is_none() {
            break;
        }
        content = rest;
    }
    content
}

fn timestamp(value: Option<&str>) -> Option<String> {
    value
        .filter(|value| DateTime::parse_from_rfc3339(value).is_ok())
        .map(str::to_owned)
}
