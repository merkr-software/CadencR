//! The order a transcript reads in.
//!
//! Rows are numbered as they are written. A message sent while the agent works
//! is written at once, but the agent takes it in later, at `received_through`:
//! what it wrote in the meantime reads before the message, not after it. A
//! message the agent has not taken in never reads before one sent earlier.
//! The desktop places messages the same way (`placeReceivedPrompts`).
//!
//! The rule is worked out here from the user's messages alone, a few hundred
//! at most: in SQL, SQLite goes over the whole transcript for each of them.

/// Whether row `m` of `agent_messages` reads before a [`Cut`]. Binds
/// `Cut::through`, then `Cut::later`.
pub const BEFORE_CUT: &str = "m.id <= ? AND m.id NOT IN (SELECT value FROM json_each(?))";

/// The messages that read below rows written after them, to left join as
/// `moved` on `moved.id = m.id`. Binds `Cut::moved`.
pub const MOVED: &str = "(SELECT value ->> 0 AS id, value ->> 1 AS through FROM json_each(?))";

/// `ORDER BY` terms that sort rows `m`, joined to [`MOVED`], as they read.
pub const IN_READING_ORDER: &str =
    "COALESCE(moved.through, m.id), m.message_type = 'user_message', m.id";

/// The user's messages of a session, as they read.
pub struct ReadingOrder(Vec<Placed>);

struct Placed {
    /// The last row that reads before it, or its own id.
    through: i64,
    id: i64,
}

/// What reads before a message, as values for the conditions above.
pub struct Cut {
    pub through: i64,
    /// JSON ids of the messages up to `through` that read from the cut on.
    pub later: String,
    /// JSON pairs of [`MOVED`].
    pub moved: String,
    /// 1-indexed position of the cut among the user's messages.
    pub ordinal: usize,
}

impl ReadingOrder {
    pub async fn load(pool: &sqlx::SqlitePool, session_id: i64) -> Result<Self, sqlx::Error> {
        let messages: Vec<(i64, Option<i64>)> = sqlx::query_as(
            "SELECT id, received_through FROM agent_messages \
             WHERE session_id = ? AND message_type = 'user_message' ORDER BY id",
        )
        .bind(session_id)
        .fetch_all(pool)
        .await?;
        let mut reached = 0;
        let mut placed: Vec<Placed> = messages
            .into_iter()
            .map(|(id, received_through)| {
                let through = received_through.unwrap_or(reached).max(id);
                reached = reached.max(received_through.unwrap_or(0));
                Placed { through, id }
            })
            .collect();
        placed.sort_by_key(|message| (message.through, message.id));
        Ok(Self(placed))
    }

    /// `None` when the session has no such message.
    pub fn cut_at(&self, message_id: i64) -> Option<Cut> {
        let position = self.0.iter().position(|placed| placed.id == message_id)?;
        let through = self.0[position].through;
        let later: Vec<i64> = self.0[position..]
            .iter()
            .map(|placed| placed.id)
            .filter(|id| *id <= through)
            .collect();
        let moved: Vec<[i64; 2]> = self
            .0
            .iter()
            .filter(|placed| placed.through > placed.id)
            .map(|placed| [placed.id, placed.through])
            .collect();
        Some(Cut {
            through,
            later: serde_json::json!(later).to_string(),
            moved: serde_json::json!(moved).to_string(),
            ordinal: position + 1,
        })
    }
}

#[cfg(test)]
mod tests {
    use sqlx::AssertSqlSafe;

    use super::*;

    const PROMPT: &str = "user_message";

    /// Reads `rows` (id, type, `received_through`; a message first) in order,
    /// and checks that a cut at each message keeps what stands before it.
    async fn order(rows: &[(i64, &str, Option<i64>)]) -> Vec<i64> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(
            "CREATE TABLE agent_messages (id INTEGER PRIMARY KEY, session_id INTEGER NOT NULL,
                message_type TEXT NOT NULL, received_through INTEGER);
             INSERT INTO agent_messages VALUES (100, 2, 'user_message', 900);",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (id, kind, through) in rows {
            sqlx::query("INSERT INTO agent_messages VALUES (?, 1, ?, ?)")
                .bind(id)
                .bind(kind)
                .bind(through)
                .execute(&pool)
                .await
                .unwrap();
        }

        let reading_order = ReadingOrder::load(&pool, 1).await.unwrap();
        assert!(reading_order.cut_at(100).is_none(), "another session");
        let select = format!(
            "SELECT m.id FROM agent_messages AS m LEFT JOIN {MOVED} AS moved ON moved.id = m.id
             WHERE m.session_id = 1"
        );
        let everything = format!("{select} ORDER BY {IN_READING_ORDER}");
        let read: Vec<i64> = sqlx::query_scalar(AssertSqlSafe(everything))
            .bind(reading_order.cut_at(rows[0].0).unwrap().moved)
            .fetch_all(&pool)
            .await
            .unwrap();

        let before = format!("{select} AND {BEFORE_CUT} ORDER BY {IN_READING_ORDER}");
        let mut ordinal = 0;
        for (position, id) in read.iter().enumerate() {
            let Some(cut) = reading_order.cut_at(*id) else {
                continue;
            };
            ordinal += 1;
            assert_eq!(cut.ordinal, ordinal, "ordinal of {id}");
            let kept: Vec<i64> = sqlx::query_scalar(AssertSqlSafe(before.clone()))
                .bind(cut.moved)
                .bind(cut.through)
                .bind(cut.later)
                .fetch_all(&pool)
                .await
                .unwrap();
            assert_eq!(kept, read[..position], "cut at {id}");
        }
        read
    }

    #[tokio::test]
    async fn a_message_reads_below_what_the_agent_wrote_before_taking_it_in() {
        let rows = [
            (1, PROMPT, Some(1)),
            (2, PROMPT, Some(4)),
            (3, "text", None),
            (4, "tool_call", None),
            (5, "text", None),
        ];
        assert_eq!(order(&rows).await, [1, 3, 4, 2, 5]);
    }

    /// The point is the last row of the session, which can be a message too.
    #[tokio::test]
    async fn messages_taken_in_together_read_as_they_were_sent() {
        let nothing_between = [
            (1, PROMPT, Some(2)),
            (2, PROMPT, Some(2)),
            (3, "text", None),
        ];
        assert_eq!(order(&nothing_between).await, [1, 2, 3]);
        let after_text = [
            (1, PROMPT, Some(3)),
            (2, PROMPT, Some(3)),
            (3, "text", None),
            (4, "text", None),
        ];
        assert_eq!(order(&after_text).await, [3, 1, 2, 4]);
    }

    #[tokio::test]
    async fn a_message_never_taken_in_stays_after_those_sent_earlier() {
        let rows = [
            (1, PROMPT, None),
            (2, PROMPT, Some(4)),
            (3, PROMPT, None),
            (4, "text", None),
            (5, "text", None),
            (6, PROMPT, None),
        ];
        assert_eq!(order(&rows).await, [1, 4, 2, 3, 5, 6]);
    }

    /// A message sent again is taken in after one sent later.
    #[tokio::test]
    async fn a_message_sent_again_reads_where_the_agent_took_it_in() {
        let rows = [
            (1, PROMPT, Some(4)),
            (2, PROMPT, Some(2)),
            (3, "text", None),
            (4, "text", None),
            (5, "text", None),
        ];
        assert_eq!(order(&rows).await, [2, 3, 4, 1, 5]);
    }
}
