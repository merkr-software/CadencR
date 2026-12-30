//! A conversation's turns, from the blobs of its store.
//!
//! The root blob lists every turn since the start, even after a compaction;
//! `session/load` replays the same list. A turn is a user message and its
//! steps, each a blob: assistant text, thinking or a tool call. The numbers
//! are the field numbers of Cursor's `agent.v1` protobuf messages.

use cadencr_provider_sdk::{ProviderError, SavedMessage, SavedMessageKind, SavedMessageRole};
use chrono::{DateTime, SecondsFormat};

use super::store::{unknown_format, Store};
use super::tools::{describe, original_step, ToolRecords};
use super::wire::Message;
use crate::extensions::todos::TodoBoard;

const ROOT_TURNS: u32 = 8;
/// The other kind of turn, a shell command the user ran in the CLI, is left
/// out of `session/load`'s replay as well.
const AGENT_TURN: u32 = 1;
const TURN_USER_MESSAGE: u32 = 1;
const TURN_STEPS: u32 = 2;
const STEP_TEXT: u32 = 1;
const STEP_TOOL_CALL: u32 = 2;
const STEP_THINKING: u32 = 3;

/// The digests of the blobs one turn is made of.
struct Turn {
    user: Option<Vec<u8>>,
    steps: Vec<Vec<u8>>,
}

struct UserMessage {
    /// Absent for a message without text, or one Cursor wrote itself (such as
    /// the end of a background command).
    prompt: Option<String>,
    started_at_ms: Option<u64>,
}

/// What a list shows of a conversation, beyond its description.
pub struct Outline {
    pub first_prompt: Option<String>,
    /// The latest date in the last turn.
    pub updated_at_ms: Option<u64>,
}

/// `None` for a conversation without a turn.
pub async fn outline(store: &mut Store) -> Result<Option<Outline>, ProviderError> {
    let turns = turn_digests(store).await?;
    let Some(last) = turns.last() else {
        return Ok(None);
    };
    let last = read_turn(store, last).await?;
    let mut updated_at_ms = None;
    if let Some(Turn { user, steps }) = last {
        for step in steps.iter().rev() {
            updated_at_ms = step_end(&store.blob(step).await?);
            if updated_at_ms.is_some() {
                break;
            }
        }
        if let (None, Some(user)) = (updated_at_ms, user) {
            updated_at_ms = read_user_message(store, &user).await?.started_at_ms;
        }
    }
    let mut first_prompt = None;
    for digest in &turns {
        if let Some(Turn {
            user: Some(user), ..
        }) = read_turn(store, digest).await?
        {
            first_prompt = read_user_message(store, &user).await?.prompt;
            if first_prompt.is_some() {
                break;
            }
        }
    }
    Ok(Some(Outline {
        first_prompt,
        updated_at_ms,
    }))
}

pub async fn messages(store: &mut Store) -> Result<Vec<SavedMessage>, ProviderError> {
    let records = ToolRecords::load(store).await?;
    let mut todos = TodoBoard::default();
    let mut messages = Vec::new();
    for digest in turn_digests(store).await? {
        let Some(turn) = read_turn(store, &digest).await? else {
            continue;
        };
        if let Some(user) = turn.user {
            let user = read_user_message(store, &user).await?;
            if let Some(prompt) = user.prompt {
                messages.push(
                    SavedMessage::builder(SavedMessageRole::User, SavedMessageKind::Text, prompt)
                        .maybe_created_at(user.started_at_ms.and_then(rfc3339))
                        .build(),
                );
            }
        }
        for step in &turn.steps {
            read_step(store, step, &records, &mut todos, &mut messages).await?;
        }
    }
    Ok(messages)
}

async fn turn_digests(store: &mut Store) -> Result<Vec<Vec<u8>>, ProviderError> {
    let Some(root) = store.root().await? else {
        return Ok(Vec::new());
    };
    let root = Message::parse(&root).ok_or_else(|| unknown_format("its state"))?;
    Ok(root.repeated(ROOT_TURNS).map(<[u8]>::to_vec).collect())
}

async fn read_turn(store: &mut Store, digest: &[u8]) -> Result<Option<Turn>, ProviderError> {
    let blob = store.blob(digest).await?;
    let turn = Message::parse(&blob).ok_or_else(|| unknown_format("a turn"))?;
    let Some(turn) = turn.bytes(AGENT_TURN) else {
        return Ok(None);
    };
    let turn = Message::parse(turn).ok_or_else(|| unknown_format("a turn"))?;
    Ok(Some(Turn {
        user: turn.bytes(TURN_USER_MESSAGE).map(<[u8]>::to_vec),
        steps: turn.repeated(TURN_STEPS).map(<[u8]>::to_vec).collect(),
    }))
}

async fn read_user_message(store: &mut Store, digest: &[u8]) -> Result<UserMessage, ProviderError> {
    let blob = store.blob(digest).await?;
    let message = Message::parse(&blob).ok_or_else(|| unknown_format("a prompt"))?;
    let is_simulated = message.varint(5) == Some(1);
    let mut prompt = message.text(1).map(ToOwned::to_owned);
    // A long text can live in a blob of its own.
    if let (None, Some(text)) = (&prompt, message.bytes(18).filter(|id| !id.is_empty())) {
        prompt = String::from_utf8(store.blob(text).await?).ok();
    }
    Ok(UserMessage {
        prompt: prompt.filter(|text| !is_simulated && !text.trim().is_empty()),
        started_at_ms: message.varint(25),
    })
}

/// When a step ended, or started if that is all Cursor kept.
fn step_end(blob: &[u8]) -> Option<u64> {
    let step = Message::parse(blob)?;
    let (kind, body) = step.entries().next()?;
    let body = Message::parse(body)?;
    let (start, end) = match kind {
        STEP_TEXT => (2, 3),
        STEP_THINKING => (3, 4),
        STEP_TOOL_CALL => (59, 60),
        _ => return None,
    };
    body.varint(end).or_else(|| body.varint(start))
}

async fn read_step(
    store: &mut Store,
    digest: &[u8],
    records: &ToolRecords,
    todos: &mut TodoBoard,
    messages: &mut Vec<SavedMessage>,
) -> Result<(), ProviderError> {
    let blob = store.blob(digest).await?;
    let step = Message::parse(&blob).ok_or_else(|| unknown_format("a step"))?;
    let Some((kind, body)) = step.entries().next() else {
        return Ok(());
    };
    let body = Message::parse(body).ok_or_else(|| unknown_format("a step"))?;
    let (message_kind, started_at) = match kind {
        STEP_TEXT => (SavedMessageKind::Text, body.varint(2)),
        STEP_THINKING => (SavedMessageKind::Thinking, body.varint(3)),
        STEP_TOOL_CALL => {
            if let Some(original) = original_step(&body) {
                let original = store.blob(original).await?;
                let step = Message::parse(&original).ok_or_else(|| unknown_format("a step"))?;
                let call = step
                    .message(STEP_TOOL_CALL)
                    .ok_or_else(|| unknown_format("a tool call"))?;
                push_tool_call(&call, records, todos, messages);
            } else {
                push_tool_call(&body, records, todos, messages);
            }
            return Ok(());
        }
        _ => {
            eprintln!("cursor connector: left out a saved step of unknown kind {kind}");
            return Ok(());
        }
    };
    if let Some(text) = body.text(1) {
        messages.push(
            SavedMessage::builder(SavedMessageRole::Assistant, message_kind, text)
                .maybe_created_at(started_at.and_then(rfc3339))
                .build(),
        );
    }
    Ok(())
}

fn push_tool_call(
    call: &Message<'_>,
    records: &ToolRecords,
    todos: &mut TodoBoard,
    messages: &mut Vec<SavedMessage>,
) {
    let saved = describe(call, records, todos);
    messages.push(
        SavedMessage::builder(
            SavedMessageRole::Assistant,
            SavedMessageKind::ToolUse,
            saved.input.to_string(),
        )
        .tool_name(saved.name)
        .maybe_tool_use_id(saved.id.clone())
        .maybe_created_at(call.varint(59).and_then(rfc3339))
        .build(),
    );
    if let Some(result) = saved.result {
        messages.push(
            SavedMessage::builder(
                SavedMessageRole::Assistant,
                SavedMessageKind::ToolResult,
                result,
            )
            .maybe_tool_use_id(saved.id)
            .maybe_created_at(call.varint(60).and_then(rfc3339))
            .build(),
        );
    }
}

pub fn rfc3339(milliseconds: u64) -> Option<String> {
    let date = DateTime::from_timestamp_millis(i64::try_from(milliseconds).ok()?)?;
    Some(date.to_rfc3339_opts(SecondsFormat::Millis, true))
}
