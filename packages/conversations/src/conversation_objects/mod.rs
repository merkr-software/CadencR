//! `GET /api/features/{feature_id}/objects`: what the agents of a conversation
//! drew or asked in it (visuals, interactive widgets, questions), and where
//! each one stands. The desktop's Home tab lists them.
//!
//! The client holds one page of the transcript, so a list built from its
//! loaded messages would stop at that page's edge: this one reads the whole
//! conversation.

mod fences;
mod model;
pub mod routes;
mod tool_calls;

use std::collections::HashMap;

use sqlx::SqlitePool;

pub use model::{AskStatus, ConversationObject, ConversationObjects, WidgetAnswer};

use crate::ui_asks::UiAskDto;
use crate::ws_session::runtime::prompt::UI_SUBMISSION_NOTE;
use fences::{drawn_fences, FenceKind};
use tool_calls::{ask_of, visual_made, ToolCallRow, TOOL_CALLS_SQL};

/// The replies that may hold a fence, and the widgets' answers. A sub-agent's
/// messages sit in its card, where a widget answers no one.
///
/// `+id`: see `PROMPTS_SQL` in `sessions/prompt_index.rs`.
const MESSAGES_SQL: &str = r#"
SELECT m.id, m.message_type, m.content, COALESCE(m.created_at, '') AS created_at, o.note
FROM agent_messages m
LEFT JOIN agent_message_origins o ON o.message_id = m.id
WHERE m.session_id IN (SELECT id FROM agent_sessions WHERE feature_id = ?1)
  AND m.message_type IN ('text', 'user_message')
  AND m.parent_tool_use_id IS NULL
  AND instr(m.content, 'cadencr-') > 0
ORDER BY +m.id"#;

/// The conversation's own visuals, and those its calls name: a fork shows the
/// visuals of the conversation it comes from.
const VISUALS_SQL: &str = r#"
SELECT v.id, last.version, last.title, v.created_at, last.created_at AS updated_at
FROM visual_artifacts v
JOIN visual_artifact_versions last ON last.visual_id = v.id
    AND last.version = (SELECT MAX(version) FROM visual_artifact_versions WHERE visual_id = v.id)
WHERE v.feature_id = ?1 OR v.id IN (SELECT value FROM json_each(?2))
ORDER BY v.id"#;

#[derive(sqlx::FromRow)]
struct MessageRow {
    id: i64,
    message_type: String,
    content: String,
    created_at: String,
    note: Option<String>,
}

#[derive(sqlx::FromRow)]
struct VisualRow {
    id: i64,
    version: i64,
    title: String,
    created_at: String,
    updated_at: String,
}

/// Everything `feature_id` drew or asked; `waiting` are the questions its
/// agents wait on now, oldest first.
pub async fn list_conversation_objects(
    pool: &SqlitePool,
    feature_id: i64,
    waiting: Vec<UiAskDto>,
) -> Result<ConversationObjects, sqlx::Error> {
    let messages: Vec<MessageRow> = sqlx::query_as(MESSAGES_SQL)
        .bind(feature_id)
        .fetch_all(pool)
        .await?;
    let calls: Vec<ToolCallRow> = sqlx::query_as(TOOL_CALLS_SQL)
        .bind(feature_id)
        .fetch_all(pool)
        .await?;

    let mut found = ConversationObjects::default();
    for message in messages {
        read_message(message, &mut found);
    }
    found
        .objects
        .extend(visuals(pool, feature_id, &calls).await?);
    found.objects.extend(asks(&calls, waiting));
    found
        .objects
        .sort_by_cached_key(|object| sortable(object.created_at()));
    Ok(found)
}

/// Rows write `YYYY-MM-DD HH:MM:SS`, live questions RFC 3339: both read in
/// order once they share a separator.
fn sortable(created_at: &str) -> String {
    created_at.replacen('T', " ", 1)
}

fn read_message(message: MessageRow, found: &mut ConversationObjects) {
    if message.message_type == "user_message" {
        if message.note.as_deref() == Some(UI_SUBMISSION_NOTE) {
            found.answers.push(WidgetAnswer {
                content: message.content,
                created_at: message.created_at,
            });
        }
        return;
    }
    for fence in drawn_fences(&message.content) {
        let (message_id, source) = (message.id, fence.source);
        let created_at = message.created_at.clone();
        found.objects.push(match fence.kind {
            FenceKind::Drawing => ConversationObject::Drawing {
                message_id,
                source,
                created_at,
            },
            FenceKind::Widget => ConversationObject::Widget {
                message_id,
                source,
                created_at,
            },
        });
    }
}

async fn visuals(
    pool: &SqlitePool,
    feature_id: i64,
    calls: &[ToolCallRow],
) -> Result<Vec<ConversationObject>, sqlx::Error> {
    // Calls come oldest first: the last one to name a visual made its version.
    let made: HashMap<i64, i64> = calls
        .iter()
        .filter_map(|call| visual_made(call).map(|visual_id| (visual_id, call.id)))
        .collect();
    let named = serde_json::Value::from(made.keys().copied().collect::<Vec<_>>()).to_string();
    let rows: Vec<VisualRow> = sqlx::query_as(VISUALS_SQL)
        .bind(feature_id)
        .bind(named)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| ConversationObject::Visual {
            message_id: made.get(&row.id).copied(),
            visual_id: row.id,
            version: row.version,
            title: row.title,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
        .collect())
}

/// The saved questions, with how each one ended. A call with no result was cut
/// with its turn, unless its session waits on that question: the newest call
/// that asked it is the one waiting.
fn asks(calls: &[ToolCallRow], mut waiting: Vec<UiAskDto>) -> Vec<ConversationObject> {
    let mut asks: Vec<ConversationObject> = calls
        .iter()
        .rev()
        .filter_map(|call| {
            let ask = ask_of(call)?;
            let (status, button, live) = match ask.ended {
                Some((status, button)) => (status, button, None),
                None => match take_waiting(&mut waiting, call, ask.title.as_deref()) {
                    Some(live) => (AskStatus::Waiting, None, Some(live)),
                    None => (AskStatus::Interrupted, None, None),
                },
            };
            Some(ConversationObject::Ask {
                message_id: Some(call.id),
                title: live.and_then(|live| live.title).or(ask.title),
                status,
                button,
                created_at: call.created_at.clone(),
            })
        })
        .collect();
    // Raised, but their call is not saved yet.
    asks.extend(waiting.into_iter().map(|live| ConversationObject::Ask {
        message_id: None,
        title: live.title,
        status: AskStatus::Waiting,
        button: None,
        created_at: live.created_at,
    }));
    asks
}

/// The question `call` waits on, out of `waiting`. Arguments saved in part, or
/// not as JSON, tell no title.
fn take_waiting(
    waiting: &mut Vec<UiAskDto>,
    call: &ToolCallRow,
    title: Option<&str>,
) -> Option<UiAskDto> {
    let at = waiting.iter().rposition(|live| {
        live.session_id == call.session_id && (title.is_none() || live.title.as_deref() == title)
    })?;
    Some(waiting.remove(at))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::visual_artifacts::test_support::visual_pool;
    use crate::visual_artifacts::{add_version, create_visual};

    fn waiting(title: &str) -> UiAskDto {
        UiAskDto {
            request_id: title.into(),
            session_id: 777,
            title: Some(title.into()),
            spec: serde_json::json!({}),
            created_at: "2026-12-31T10:00:00.000Z".into(),
        }
    }

    fn ask(message_id: Option<i64>, title: &str, status: AskStatus) -> ConversationObject {
        ConversationObject::Ask {
            message_id,
            title: Some(title.into()),
            status,
            button: None,
            created_at: match message_id {
                Some(id) => format!("2026-12-30 10:00:{id:02}"),
                None => "2026-12-31T10:00:00.000Z".into(),
            },
        }
    }

    async fn message(pool: &SqlitePool, id: i64, kind: &str, content: &str) {
        sqlx::query(
            "INSERT INTO agent_messages (id, session_id, role, message_type, content, created_at)
             VALUES (?1, 777, 'assistant', ?2, ?3, printf('2026-12-30 10:00:%02d', ?1))",
        )
        .bind(id)
        .bind(kind)
        .bind(content)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn call(pool: &SqlitePool, id: i64, tool: &str, input: &str, result: Option<&str>) {
        for (id, kind, content) in [
            (id, "tool_call", Some(input)),
            (id + 1, "tool_result", result),
        ] {
            let Some(content) = content else { continue };
            message(pool, id, kind, content).await;
        }
        sqlx::query(
            "UPDATE agent_messages SET tool_use_id = 'call-' || ?1,
                 tool_name = CASE WHEN id = ?1 THEN 'mcp__cadencr-project__' || ?2 END
             WHERE id IN (?1, ?1 + 1)",
        )
        .bind(id)
        .bind(tool)
        .execute(pool)
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn lists_fences_and_the_answers_that_name_them() {
        let pool = visual_pool().await;
        message(&pool, 1, "text", "Pick:\n```cadencr-ui\n{}\n```").await;
        message(&pool, 2, "user_message", "about ```cadencr-ui").await;
        let answer = "<cadencr-ui-submit widget=\"x\">\n{}\n</cadencr-ui-submit>";
        message(&pool, 3, "user_message", answer).await;
        sqlx::query(
            "INSERT INTO agent_message_origins (message_id, origin_kind, note)
             VALUES (3, 'system_generated', 'ui_submission')",
        )
        .execute(&pool)
        .await
        .unwrap();
        message(&pool, 4, "text", "```cadencr-html\n<p>hi</p>\n```").await;
        message(&pool, 5, "thinking", "```cadencr-ui\n{}\n```").await;

        let found = list_conversation_objects(&pool, 42, vec![]).await.unwrap();

        assert_eq!(
            found.objects,
            [
                ConversationObject::Widget {
                    message_id: 1,
                    source: "{}".into(),
                    created_at: "2026-12-30 10:00:01".into(),
                },
                ConversationObject::Drawing {
                    message_id: 4,
                    source: "<p>hi</p>".into(),
                    created_at: "2026-12-30 10:00:04".into(),
                },
            ]
        );
        assert_eq!(found.answers.len(), 1);
        assert_eq!(found.answers[0].content, answer);
    }

    #[tokio::test]
    async fn a_visual_shows_its_latest_version_and_the_call_that_made_it() {
        let pool = visual_pool().await;
        let create = |feature_id, title| {
            create_visual()
                .pool(&pool)
                .feature_id(feature_id)
                .session_id(777)
                .title(title)
                .html("<p>1</p>")
                .call()
        };
        let own = create(42, "Load").await.unwrap();
        let elsewhere = create(43, "Forked").await.unwrap();
        create(43, "Unrelated").await.unwrap();
        add_version()
            .pool(&pool)
            .visual_id(own)
            .parent_version(1)
            .session_id(777)
            .title("Load, by day")
            .html("<p>2</p>")
            .call()
            .await
            .unwrap();
        let result = |id: i64| format!("{{\"visual_id\":{id},\"version\":1,\"title\":\"t\"}}");
        call(&pool, 1, "project_visual_create", "{}", Some(&result(own))).await;
        call(&pool, 3, "project_visual_edit", "{}", Some(&result(own))).await;
        call(
            &pool,
            5,
            "project_visual_create",
            "{}",
            Some(&result(elsewhere)),
        )
        .await;

        let found = list_conversation_objects(&pool, 42, vec![]).await.unwrap();

        let shown: Vec<_> = found
            .objects
            .iter()
            .map(|object| match object {
                ConversationObject::Visual {
                    visual_id,
                    version,
                    title,
                    message_id,
                    ..
                } => (*visual_id, *version, title.as_str(), *message_id),
                other => panic!("not a visual: {other:?}"),
            })
            .collect();
        assert_eq!(
            shown,
            [
                (own, 2, "Load, by day", Some(3)),
                (elsewhere, 1, "Forked", Some(5)),
            ]
        );
    }

    #[tokio::test]
    async fn an_unanswered_call_waits_only_while_a_question_does() {
        let pool = visual_pool().await;
        call(&pool, 1, "project_ask_ui", r#"{"title":"Cut"}"#, None).await;
        let dismissed = r#"{"outcome":"cancelled","reason":"user"}"#;
        call(
            &pool,
            3,
            "project_ask_ui",
            r#"{"title":"No"}"#,
            Some(dismissed),
        )
        .await;
        call(&pool, 5, "project_ask_ui", r#"{"title":"Now"}"#, None).await;
        let list = |live| list_conversation_objects(&pool, 42, live);

        assert_eq!(
            list(vec![waiting("Now")]).await.unwrap().objects,
            [
                ask(Some(1), "Cut", AskStatus::Interrupted),
                ask(Some(3), "No", AskStatus::Dismissed),
                ask(Some(5), "Now", AskStatus::Waiting),
            ]
        );
        // Asked again, its call not saved yet: the one that was cut stays cut.
        assert_eq!(
            list(vec![waiting("Now"), waiting("Unsaved")])
                .await
                .unwrap()
                .objects,
            [
                ask(Some(1), "Cut", AskStatus::Interrupted),
                ask(Some(3), "No", AskStatus::Dismissed),
                ask(Some(5), "Now", AskStatus::Waiting),
                ask(None, "Unsaved", AskStatus::Waiting),
            ]
        );
        // Another session of the conversation waits on a question of the same name.
        let elsewhere = UiAskDto {
            session_id: 778,
            ..waiting("Now")
        };
        assert_eq!(
            list(vec![elsewhere]).await.unwrap().objects[2..],
            [
                ask(Some(5), "Now", AskStatus::Interrupted),
                ask(None, "Now", AskStatus::Waiting),
            ]
        );
        assert_eq!(
            list(vec![]).await.unwrap().objects[2],
            ask(Some(5), "Now", AskStatus::Interrupted)
        );
    }
}
