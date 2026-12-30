//! Reading one conversation: enough of it for a list row, or all of it.
//!
//! A reverted or forked thread keeps only its new lines and names the rollout
//! it continues from (`history_base`): that one is read first, up to the line
//! where they part.

use std::ops::ControlFlow;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::Value;

use super::files::{for_each_line, RolloutFile, RolloutIndex};
use super::header::{self, Header, HistoryBase};
use super::items::{self, Line};
use crate::adapter::{AgentRuntimeAdapter, SavedConversation, SavedTranscript};
use crate::imports::types::is_naming_request;

/// The first prompt comes after the instructions, usually within 100 KB. One
/// that is further is left out of the row rather than searched for.
const SUMMARY_LIMIT: u64 = 8 * 1024 * 1024;
/// Reverts chained on one another; past this the chain is a loop.
const MAX_BASES: usize = 64;

/// The row of a conversation; `None` when it holds no message, or is one of
/// Cadencr's own naming runs.
pub(super) fn summarize(
    index: &RolloutIndex,
    file: &RolloutFile,
    header: Header,
) -> std::io::Result<Option<SavedConversation>> {
    let mut title = None;
    let mut answered = false;
    let ended = walk(
        index,
        file,
        header.base.as_ref(),
        Some(SUMMARY_LIMIT),
        &mut |line| {
            answered |= contains(line, b"\"assistant\"");
            if contains(line, b"\"user\"") {
                let value = serde_json::from_slice(line).ok();
                title = value.as_ref().and_then(items::user_text);
            }
            match title {
                Some(_) => ControlFlow::Break(()),
                None => ControlFlow::Continue(()),
            }
        },
    )?;
    if ended && title.is_none() && !answered {
        return Ok(None);
    }
    if title.as_deref().is_some_and(is_naming_request) {
        return Ok(None);
    }
    // Codex keeps a rollout's time at its last event, compressed or not.
    let modified = std::fs::metadata(&file.path)?.modified()?;
    let updated_at = DateTime::<Utc>::from(modified).to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(Some(SavedConversation {
        title,
        updated_at: Some(updated_at),
        ..conversation(file, header)
    }))
}

/// The whole conversation, `None` in the same cases as [`summarize`].
pub(super) fn read(
    index: &RolloutIndex,
    file: &RolloutFile,
    header: Header,
    adapter: &dyn AgentRuntimeAdapter,
) -> std::io::Result<Option<SavedTranscript>> {
    let mut messages = Vec::new();
    let mut model = None;
    let mut last_timestamp = None;
    walk(index, file, header.base.as_ref(), None, &mut |line| {
        let value: Value = match serde_json::from_slice(line) {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!(file = %file.path.display(), %error, "skipping malformed Codex rollout line");
                return ControlFlow::Continue(());
            }
        };
        if let Some(timestamp) = value.get("timestamp").and_then(Value::as_str) {
            last_timestamp = Some(timestamp.to_owned());
        }
        match items::parse_line(&value, adapter) {
            Some(Line::Model(name)) => model = Some(name),
            Some(Line::Messages(parsed)) => messages.extend(parsed),
            None => {}
        }
        ControlFlow::Continue(())
    })?;
    let title = messages
        .iter()
        .find(|message| items::is_user_text(message))
        .map(|message| message.content.clone());
    if messages.is_empty() || title.as_deref().is_some_and(is_naming_request) {
        return Ok(None);
    }
    let conversation = SavedConversation {
        title,
        model,
        updated_at: last_timestamp,
        ..conversation(file, header)
    };
    Ok(Some(SavedTranscript {
        conversation,
        messages,
    }))
}

fn conversation(file: &RolloutFile, header: Header) -> SavedConversation {
    SavedConversation::builder(file.thread_id.clone(), header.cwd)
        .maybe_branch(header.branch)
        .maybe_started_at(header.started_at)
        .build()
}

type Each<'a> = &'a mut dyn FnMut(&[u8]) -> ControlFlow<()>;

/// Every line of the conversation, oldest first. True when all were read.
fn walk(
    index: &RolloutIndex,
    file: &RolloutFile,
    base: Option<&HistoryBase>,
    limit: Option<u64>,
    each: Each<'_>,
) -> std::io::Result<bool> {
    for (base, end) in bases(index, base)? {
        let mut parted = false;
        let ended = for_each_line(&base.path, limit, |line| {
            if ordinal(line).is_some_and(|ordinal| ordinal >= end) {
                parted = true;
                return ControlFlow::Break(());
            }
            each(line)
        })?;
        if !ended && !parted {
            return Ok(false);
        }
    }
    for_each_line(&file.path, limit, each)
}

/// The rollouts a thread continues from, oldest first, each with the ordinal
/// where the next one takes over. The history before a rollout that is gone
/// is lost; the rest still reads.
fn bases<'a>(
    index: &'a RolloutIndex,
    base: Option<&HistoryBase>,
) -> std::io::Result<Vec<(&'a RolloutFile, u64)>> {
    let mut out = Vec::new();
    let mut next = base.cloned();
    while let Some(base) = next.take() {
        let Some(file) = index.base(&base.thread_id) else {
            tracing::warn!(rollout = %base.thread_id, "a Codex conversation continues from a rollout that is gone");
            break;
        };
        if out.len() == MAX_BASES {
            break;
        }
        out.push((file, base.end_ordinal_exclusive));
        next = header::read(&file.path, |_| true)?.and_then(|header| header.base);
    }
    out.reverse();
    Ok(out)
}

fn ordinal(line: &[u8]) -> Option<u64> {
    #[derive(Deserialize)]
    struct Ordinal {
        ordinal: Option<u64>,
    }
    serde_json::from_slice::<Ordinal>(line).ok()?.ordinal
}

fn contains(line: &[u8], needle: &[u8]) -> bool {
    line.windows(needle.len()).any(|window| window == needle)
}
