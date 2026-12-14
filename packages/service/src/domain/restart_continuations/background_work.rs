//! Conversations whose runtime still owes them a resume between turns.
//!
//! A provider can launch work that outlives the turn (background commands,
//! agents, monitors, a scheduled wake-up) and start the next turn on its own
//! once it settles. The session is not `running` meanwhile, so the turn
//! capture alone would miss it: a restart kills the work with its runtime and
//! the conversation waits forever. The stream reader records here when its
//! runtime starts and stops owing a resume; the restart capture reads it.
//!
use chrono::{DateTime, Utc};
use sqlx::SqlitePool;

use crate::domain::sessions::repository::preview_snippet;

/// The form timestamps here are stored and compared in.
pub(super) fn stamp(at: DateTime<Utc>) -> String {
    at.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// The longest task label kept: enough to tell the agent which of its
/// commands it was.
const TASK_LABEL_CHARS: usize = 200;

/// Publish work on behalf of the current reader, with what the provider
/// calls its live tasks, or forget only that reader's work. A stopped turn's
/// reader may already be writing when Stop arrives. A reader that rewrites
/// its tasks keeps the time it started owing the resume.
pub(crate) async fn write_background_work(
    pool: &SqlitePool,
    session_id: i64,
    reader_id: &str,
    owed: Option<(DateTime<Utc>, &[String])>,
) -> Result<bool, sqlx::Error> {
    let owes = owed.is_some();
    let result = match owed {
        Some((since, tasks)) => {
            sqlx::query(
                "INSERT INTO agent_background_work (session_id, since, reader_id, tasks)
             SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (
                 SELECT 1 FROM agent_user_stops WHERE session_id = ?1
             )
             ON CONFLICT(session_id) DO UPDATE SET
                 since = CASE WHEN reader_id = excluded.reader_id
                     THEN since ELSE excluded.since END,
                 reader_id = excluded.reader_id, tasks = excluded.tasks",
            )
            .bind(session_id)
            .bind(stamp(since))
            .bind(reader_id)
            .bind(task_lines(tasks))
            .execute(pool)
            .await?
        }
        None => {
            sqlx::query("DELETE FROM agent_background_work WHERE session_id = ? AND reader_id = ?")
                .bind(session_id)
                .bind(reader_id)
                .execute(pool)
                .await?
        }
    };
    Ok(owes && result.rows_affected() == 1)
}

/// One line per task, whitespace collapsed and long labels cut, as the
/// continuation prompt lists them; `None` when no task is named.
fn task_lines(tasks: &[String]) -> Option<String> {
    let lines: Vec<String> = tasks
        .iter()
        .map(|task| preview_snippet(task, TASK_LABEL_CHARS))
        .filter(|line| !line.is_empty())
        .collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

#[cfg(test)]
pub(crate) async fn record_background_work(
    pool: &SqlitePool,
    session_id: i64,
    owed_since: Option<DateTime<Utc>>,
) -> Result<(), sqlx::Error> {
    let owed = owed_since.map(|since| (since, &[][..]));
    write_background_work(pool, session_id, "test-reader", owed)
        .await
        .map(|_| ())
}

/// Forget every record once the restart capture has read them: the runtimes
/// that owed those resumes are gone. Runs in the capture's transaction.
pub(super) async fn clear(conn: &mut sqlx::SqliteConnection) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM agent_background_work")
        .execute(conn)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::restart_continuations::store::tests::session;
    use crate::domain::schedules::repository::test_support::fixture;

    async fn recorded(pool: &SqlitePool) -> Vec<i64> {
        sqlx::query_scalar("SELECT session_id FROM agent_background_work ORDER BY session_id")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn records_are_idempotent_and_cleared_per_session_or_all_at_once() {
        let (pool, _, feature_id) = fixture().await;
        let first = session(&pool, feature_id, "completed").await;
        let second = session(&pool, feature_id, "completed").await;
        let now = Some(Utc::now());

        record_background_work(&pool, first, now).await.unwrap();
        record_background_work(&pool, first, now).await.unwrap();
        record_background_work(&pool, second, now).await.unwrap();
        assert_eq!(recorded(&pool).await, vec![first, second]);

        record_background_work(&pool, first, None).await.unwrap();
        assert_eq!(recorded(&pool).await, vec![second]);

        clear(&mut pool.acquire().await.unwrap()).await.unwrap();
        assert!(recorded(&pool).await.is_empty());
    }

    #[tokio::test]
    async fn the_record_names_each_live_task_on_one_line() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "completed").await;
        let stored = || async {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT tasks FROM agent_background_work WHERE session_id = ?",
            )
            .bind(session_id)
            .fetch_one(&pool)
            .await
            .unwrap()
        };
        let long = "é".repeat(TASK_LABEL_CHARS + 5);
        let tasks = ["Commit the\n  staged changes".to_string(), " ".into(), long];

        let since = Utc::now();
        write_background_work(&pool, session_id, "reader", Some((since, &tasks)))
            .await
            .unwrap();
        let cut = format!("{}…", "é".repeat(TASK_LABEL_CHARS));
        assert_eq!(
            stored().await,
            Some(format!("Commit the staged changes\n{cut}"))
        );

        let later = since + chrono::Duration::minutes(5);
        write_background_work(&pool, session_id, "reader", Some((later, &[])))
            .await
            .unwrap();
        assert_eq!(
            stored().await,
            None,
            "the refreshed record names what still runs"
        );
        let kept: String =
            sqlx::query_scalar("SELECT since FROM agent_background_work WHERE session_id = ?")
                .bind(session_id)
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(
            kept,
            stamp(since),
            "the same reader still owes it since then"
        );
    }

    #[tokio::test]
    async fn an_older_reader_cannot_clear_its_successors_work() {
        let (pool, _, feature_id) = fixture().await;
        let session_id = session(&pool, feature_id, "completed").await;
        let since = Some((Utc::now(), &[][..]));
        write_background_work(&pool, session_id, "old", since)
            .await
            .unwrap();
        write_background_work(&pool, session_id, "new", since)
            .await
            .unwrap();

        write_background_work(&pool, session_id, "old", None)
            .await
            .unwrap();

        assert_eq!(recorded(&pool).await, vec![session_id]);
        write_background_work(&pool, session_id, "new", None)
            .await
            .unwrap();
        assert!(recorded(&pool).await.is_empty());
    }
}
