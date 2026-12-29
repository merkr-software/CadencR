//! Timestamp-based diff for appending only genuinely-newer provider events.
//!
//! Live rows are written with SQLite's `datetime('now')` (`YYYY-MM-DD HH:MM:SS`)
//! while provider logs use ISO8601 (`…T…Z`), so the two are *not*
//! string-comparable — we parse both to `DateTime<Utc>` and compare instants.
//!
//! An ACP agent replays its history without dates: its new turns are then those
//! after the last prompt Cadencr knows.

use chrono::{DateTime, NaiveDateTime, Timelike, Utc};
use sqlx::SqlitePool;

use crate::error::AppError;

use super::persistence::insert_message;
use crate::adapter::SavedTranscript;
use crate::imports::types::ImportedMessage;

/// Newest stored-message instant for a session, or `None` when the session has
/// no messages yet (in which case the whole conversation is appended).
///
/// A raw string `MAX()` is unreliable across our two formats (SQLite-naive
/// `YYYY-MM-DD HH:MM:SS` vs ISO8601 `…T…Z`, which sort differently), so we let
/// SQLite's `datetime()` normalize both to a comparable second-precision string
/// and `MAX` that — one value back instead of every row.
pub(super) async fn latest_message_time(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Option<DateTime<Utc>>, AppError> {
    let max: Option<String> = sqlx::query_scalar(
        "SELECT MAX(datetime(created_at)) FROM agent_messages WHERE session_id = ?",
    )
    .bind(session_id)
    .fetch_one(pool)
    .await?;
    Ok(max.as_deref().and_then(parse_timestamp))
}

pub(super) async fn append_new_messages(
    write_pool: &SqlitePool,
    session_id: i64,
    transcript: &SavedTranscript,
    cutoff: Option<DateTime<Utc>>,
) -> Result<u32, AppError> {
    // Compare at whole-second granularity: live rows are stored with SQLite's
    // second-precision `datetime('now')`, while provider logs carry sub-second
    // ISO timestamps. Without truncating, the provider's *twin* of the newest
    // stored message (e.g. `…48.828Z` vs the stored `…48`) reads as newer and
    // gets re-appended — duplicating the tail on every sync.
    let cutoff = cutoff.map(truncate_to_seconds);
    // Only append events we can time-place strictly after the cutoff.
    let is_newer = |msg: &ImportedMessage| {
        let ts = msg.created_at.as_deref().and_then(parse_timestamp);
        ts.is_some_and(|ts| cutoff.is_none_or(|cutoff| truncate_to_seconds(ts) > cutoff))
    };
    let messages = &transcript.messages;
    let newer: Vec<&ImportedMessage> = if messages.iter().all(|msg| msg.created_at.is_none()) {
        let known = stored_prompts(write_pool, session_id).await?;
        let start = first_unknown_turn(messages, &known).ok_or_else(|| {
            AppError::BadRequest(
                "The agent's saved conversation has no dates and doesn't match this one, so its new messages can't be told apart.".into(),
            )
        })?;
        messages[start..].iter().collect()
    } else {
        messages.iter().filter(|msg| is_newer(msg)).collect()
    };

    let mut tx = write_pool.begin().await?;
    let model = transcript.conversation.model.as_deref();
    for msg in &newer {
        insert_message(&mut tx, session_id, msg, model).await?;
    }
    tx.commit().await?;
    Ok(newer.len() as u32)
}

/// The prompts of a session, oldest first.
async fn stored_prompts(pool: &SqlitePool, session_id: i64) -> Result<Vec<String>, AppError> {
    Ok(sqlx::query_scalar(
        "SELECT content FROM agent_messages \
         WHERE session_id = ? AND role = 'user' AND message_type = 'user_message' ORDER BY id",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await?)
}

/// Where the turns Cadencr does not know start in an undated transcript: at
/// the prompt after the last known one. That one is looked for at its own rank
/// first, since a short prompt ("continue") comes back. `None` when it is
/// nowhere: appending would risk repeating what is already there.
fn first_unknown_turn(messages: &[ImportedMessage], known: &[String]) -> Option<usize> {
    let Some(last) = known.last().map(|text| words(text)) else {
        return Some(0);
    };
    let prompts: Vec<usize> = (0..messages.len())
        .filter(|&at| messages[at].role == "user" && messages[at].message_type == "text")
        .collect();
    let is_last = |rank: &usize| {
        let prompt = prompts.get(*rank).map(|&at| words(&messages[at].content));
        prompt.as_ref() == Some(&last)
    };
    let rank = Some(known.len() - 1)
        .filter(is_last)
        .or_else(|| (0..prompts.len()).rev().find(is_last))?;
    Some(prompts.get(rank + 1).copied().unwrap_or(messages.len()))
}

/// A replay may lay the same prompt out with other white space.
fn words(text: &str) -> Vec<&str> {
    text.split_whitespace().collect()
}

/// Drop sub-second precision so SQLite-naive (second) and ISO8601 (millisecond)
/// timestamps for the same event compare equal.
fn truncate_to_seconds(dt: DateTime<Utc>) -> DateTime<Utc> {
    dt.with_nanosecond(0).unwrap_or(dt)
}

/// Parse a stored or provider timestamp to a UTC instant. Handles ISO8601
/// (provider logs) and SQLite's naive `datetime('now')` format (live rows,
/// treated as UTC). Returns `None` for anything we can't place.
fn parse_timestamp(raw: &str) -> Option<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(raw) {
        return Some(dt.with_timezone(&Utc));
    }
    NaiveDateTime::parse_from_str(raw, "%Y-%m-%d %H:%M:%S")
        .ok()
        .map(|naive| DateTime::<Utc>::from_naive_utc_and_offset(naive, Utc))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapter::SavedConversation;
    use sqlx::sqlite::SqlitePoolOptions;

    fn msg(ts: &str) -> ImportedMessage {
        ImportedMessage {
            role: "assistant".into(),
            content: format!("at {ts}"),
            message_type: "text".into(),
            tool_name: None,
            tool_use_id: None,
            model: Some("claude".into()),
            created_at: Some(ts.into()),
        }
    }

    fn conv_with(timestamps: &[&str]) -> SavedTranscript {
        SavedTranscript {
            conversation: SavedConversation::builder("s", "/repo")
                .model("claude")
                .build(),
            messages: timestamps.iter().map(|ts| msg(ts)).collect(),
        }
    }

    async fn pool_with_messages(stored: &[&str]) -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query("CREATE TABLE agent_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, message_type TEXT NOT NULL DEFAULT 'text', tool_name TEXT, tool_use_id TEXT, parent_tool_use_id TEXT, model TEXT, message_uuid TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))")
            .execute(&pool)
            .await
            .unwrap();
        for ts in stored {
            sqlx::query(
                "INSERT INTO agent_messages (session_id, role, content, created_at) VALUES (1, 'user', 'x', ?)",
            )
            .bind(ts)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool
    }

    #[test]
    fn parse_timestamp_handles_both_formats() {
        let iso = parse_timestamp("2026-05-27T19:56:38.828Z").unwrap();
        let sqlite = parse_timestamp("2026-05-27 19:56:38").unwrap();
        // The SQLite-naive value is the earlier instant despite sorting later
        // as a raw string ('T' > ' '), which is exactly why we parse.
        assert!(sqlite < iso);
        assert!(parse_timestamp("not a date").is_none());
    }

    #[tokio::test]
    async fn appends_only_messages_newer_than_cutoff() {
        // Stored conversation ends at 12:00:05 (SQLite-naive / UTC).
        let pool = pool_with_messages(&["2026-05-27 12:00:00", "2026-05-27 12:00:05"]).await;
        let cutoff = latest_message_time(&pool, 1).await.unwrap();

        // Provider log re-states the existing tail (ISO twin of 12:00:05) plus
        // two genuinely-newer CLI events.
        let conv = conv_with(&[
            "2026-05-27T12:00:05.000Z",
            "2026-05-27T12:01:00.000Z",
            "2026-05-27T12:02:00.000Z",
        ]);
        let added = append_new_messages(&pool, 1, &conv, cutoff).await.unwrap();
        assert_eq!(added, 2);

        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_messages")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 4);
    }

    #[tokio::test]
    async fn subsecond_twin_of_stored_tail_is_not_reappended() {
        // Live row stored at second precision; the provider log's twin of that
        // same event carries sub-second precision and would sort as "newer"
        // without truncation — the exact cause of duplicate-on-resync.
        let pool = pool_with_messages(&["2026-05-27 12:00:05"]).await;
        let cutoff = latest_message_time(&pool, 1).await.unwrap();

        let conv = conv_with(&["2026-05-27T12:00:05.828Z", "2026-05-27T12:00:30.000Z"]);
        let added = append_new_messages(&pool, 1, &conv, cutoff).await.unwrap();
        assert_eq!(added, 1, "only the genuinely-later event should append");
    }

    #[tokio::test]
    async fn appends_everything_when_session_empty() {
        let pool = pool_with_messages(&[]).await;
        let cutoff = latest_message_time(&pool, 1).await.unwrap();
        assert!(cutoff.is_none());

        let conv = conv_with(&["2026-05-27T12:00:00.000Z", "2026-05-27T12:01:00.000Z"]);
        let added = append_new_messages(&pool, 1, &conv, cutoff).await.unwrap();
        assert_eq!(added, 2);
    }

    #[tokio::test]
    async fn skips_messages_without_a_timestamp() {
        let pool = pool_with_messages(&["2026-05-27 12:00:00"]).await;
        let cutoff = latest_message_time(&pool, 1).await.unwrap();

        let mut conv = conv_with(&["2026-05-27T12:05:00.000Z"]);
        conv.messages.push(ImportedMessage {
            created_at: None,
            ..msg("ignored")
        });
        let added = append_new_messages(&pool, 1, &conv, cutoff).await.unwrap();
        assert_eq!(added, 1);
    }

    /// `(role, content)` of an undated transcript, as an ACP agent replays it.
    fn undated(turns: &[(&str, &str)]) -> SavedTranscript {
        let mut transcript = conv_with(&[]);
        transcript.messages = turns
            .iter()
            .map(|(role, content)| ImportedMessage {
                role: (*role).into(),
                content: (*content).into(),
                created_at: None,
                ..msg("")
            })
            .collect();
        transcript
    }

    async fn sync(pool: &SqlitePool, transcript: &SavedTranscript) -> Result<u32, AppError> {
        let cutoff = latest_message_time(pool, 1).await?;
        append_new_messages(pool, 1, transcript, cutoff).await
    }

    #[tokio::test]
    async fn an_undated_transcript_adds_the_turns_after_the_last_known_prompt() {
        let pool = pool_with_messages(&[]).await;
        let mut turns = vec![("user", "go on"), ("assistant", "one")];
        assert_eq!(sync(&pool, &undated(&turns)).await.unwrap(), 2);
        assert_eq!(sync(&pool, &undated(&turns)).await.unwrap(), 0);

        // The same words again are a new turn, not the known one.
        turns.extend([("user", "go on"), ("assistant", "two")]);
        assert_eq!(sync(&pool, &undated(&turns)).await.unwrap(), 2);
        assert_eq!(sync(&pool, &undated(&turns)).await.unwrap(), 0);

        // The agent may have dropped its oldest turns.
        let mut compacted = vec![("user", "go  on\n"), ("assistant", "two")];
        compacted.extend([("user", "last"), ("assistant", "three")]);
        assert_eq!(sync(&pool, &undated(&compacted)).await.unwrap(), 2);
    }

    #[tokio::test]
    async fn an_undated_transcript_that_does_not_match_is_refused() {
        let pool = pool_with_messages(&[]).await;
        sync(&pool, &undated(&[("user", "mine")])).await.unwrap();
        let other = undated(&[("user", "theirs"), ("assistant", "reply")]);
        assert!(matches!(
            sync(&pool, &other).await,
            Err(AppError::BadRequest(_))
        ));
    }
}
