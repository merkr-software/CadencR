//! SQL for `restart_continuations`.

use sqlx::{FromRow, SqlitePool};

use super::{
    transcript, QUIT_BACKGROUND_MARKER_CONTENT, QUIT_MARKER_CONTENT,
    RESTART_BACKGROUND_MARKER_CONTENT, RESTART_MARKER_CONTENT,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Cause {
    Shutdown,
    Crash,
}

impl Cause {
    fn as_str(self) -> &'static str {
        match self {
            Self::Shutdown => "shutdown",
            Self::Crash => "crash",
        }
    }
}

/// What the user wanted for a captured turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Intent {
    Resume,
    /// They quit Cadencr.
    Stop,
}

impl Intent {
    fn as_str(self) -> &'static str {
        match self {
            Self::Resume => "resume",
            Self::Stop => "stop",
        }
    }
}

/// The [`Intent`] for each [`Kind`] a capture opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Intents {
    pub turn: Intent,
    pub background: Intent,
}

/// The same intent for turns and background work.
impl From<Intent> for Intents {
    fn from(intent: Intent) -> Self {
        Self {
            turn: intent,
            background: intent,
        }
    }
}

/// What a restart cut off.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    /// A turn was running.
    Turn,
    /// The turn had ended, but background work (or a scheduled wake-up) the
    /// runtime would have resumed the agent for was still pending.
    Background,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Turn => "turn",
            Self::Background => "background",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Resolution {
    Resumed,
    Skipped,
    Failed,
}

impl Resolution {
    fn as_str(self) -> &'static str {
        match self {
            Self::Resumed => "resumed",
            Self::Skipped => "skipped",
            Self::Failed => "failed",
        }
    }
}

/// A captured turn with the session and conversation state the guards read.
#[derive(Debug, Clone, FromRow)]
pub(super) struct PendingContinuation {
    pub id: i64,
    pub session_id: i64,
    pub app_version: Option<String>,
    pub intent: String,
    /// A [`Kind`].
    pub kind: String,
    pub feature_id: i64,
    pub project_id: i64,
    pub feature_title: String,
    pub feature_archived: bool,
    pub has_resume_id: bool,
    /// The background tasks a [`Kind::Background`] capture found running,
    /// one per line, as the provider named them.
    pub stopped_tasks: Option<String>,
}

impl PendingContinuation {
    pub(super) fn stop_requested(&self) -> bool {
        self.intent == Intent::Stop.as_str()
    }

    /// The restart found no turn running, only background work (see
    /// [`Kind::Background`]).
    pub(super) fn background_work(&self) -> bool {
        self.kind == Kind::Background.as_str()
    }

    /// What the provider called each background task the restart stopped.
    pub(super) fn stopped_tasks(&self) -> impl Iterator<Item = &str> {
        self.stopped_tasks
            .as_deref()
            .into_iter()
            .flat_map(str::lines)
    }
}

/// Open a continuation for every top-level session still mid-turn, or whose
/// runtime still owed it a resume for background work. A session
/// that already has one open keeps it. If its turn finished during shutdown
/// and only background work remains, keep the continuation for that work.
#[cfg(test)]
pub(super) async fn capture_running(
    pool: &SqlitePool,
    cause: Cause,
    intents: impl Into<Intents>,
    app_version: Option<&str>,
) -> Result<u64, sqlx::Error> {
    let mut conn = pool.acquire().await?;
    capture(
        &mut conn,
        cause,
        intents.into(),
        app_version,
        CaptureScope::All,
    )
    .await
}

#[derive(Clone, Copy)]
pub(super) enum CaptureScope<'a> {
    All,
    Session(i64),
    Background { session_id: i64, reader_id: &'a str },
}

/// Apply a quit to continuations that were already pending, then capture
/// the newly interrupted sessions.
pub(super) async fn capture_with_intent(
    conn: &mut sqlx::SqliteConnection,
    cause: Cause,
    intents: Intents,
    app_version: Option<&str>,
    scope: CaptureScope<'_>,
) -> Result<u64, sqlx::Error> {
    if intents != Intent::Resume.into() && matches!(scope, CaptureScope::All) {
        sqlx::query(
            "UPDATE restart_continuations SET intent = 'stop'
             WHERE state = 'pending' AND intent = 'resume'
               AND CASE kind WHEN 'turn' THEN ? ELSE ? END = 'stop'",
        )
        .bind(intents.turn.as_str())
        .bind(intents.background.as_str())
        .execute(&mut *conn)
        .await?;
    }
    capture(conn, cause, intents, app_version, scope).await
}

async fn capture(
    conn: &mut sqlx::SqliteConnection,
    cause: Cause,
    intents: Intents,
    app_version: Option<&str>,
    scope: CaptureScope<'_>,
) -> Result<u64, sqlx::Error> {
    let (session_id, reader_id) = match scope {
        CaptureScope::All => (None, None),
        CaptureScope::Session(id) => (Some(id), None),
        CaptureScope::Background {
            session_id,
            reader_id,
        } => (Some(session_id), Some(reader_id)),
    };
    // Top-level sessions mid-turn or owed a resume for background work,
    // optionally just one. A `!` command the user runs through Cadencr marks
    // its session `running` too, but there is no agent turn to resume: its
    // transcript row, still `running`, tells it apart. Nor is a turn the user
    // stopped: their Stop is recorded before the runtime is told, and the next
    // turn forgets it before it is marked `running`. Nor is a turn that ended
    // while background work keeps the session `running`: its `ended_at` is
    // set until the next turn starts.
    let result = sqlx::query(
        "INSERT INTO restart_continuations
             (session_id, cause, intent, app_version, kind, stopped_tasks)
         SELECT id, ?, CASE WHEN mid_turn THEN ? ELSE ? END, ?,
                CASE WHEN mid_turn THEN ? ELSE ? END,
                CASE WHEN mid_turn THEN NULL ELSE tasks END
         FROM (
             SELECT id,
                    (SELECT w.tasks FROM agent_background_work w
                     WHERE w.session_id = s.id) AS tasks,
                    status = 'running' AND ended_at IS NULL AND NOT EXISTS (
                        SELECT 1 FROM agent_messages m
                        WHERE m.session_id = s.id
                          AND m.message_type = 'tool_call' AND m.tool_name = 'Bash'
                          AND json_valid(m.content)
                          AND json_extract(m.content, '$.__cadencr_user_shell.strategy')
                              = 'cadencr_managed'
                          AND json_extract(m.content, '$.status') = 'running'
                    ) AND NOT EXISTS (
                        SELECT 1 FROM agent_user_stops u WHERE u.session_id = s.id
                    ) AS mid_turn,
                    EXISTS (
                        SELECT 1 FROM agent_background_work w
                        WHERE w.session_id = s.id
                          AND NOT EXISTS (
                              SELECT 1 FROM agent_user_stops u
                              WHERE u.session_id = s.id
                          )
                    ) AS owes_resume
             FROM (
                 SELECT * FROM agent_sessions WHERE ?7 IS NULL
                 UNION ALL SELECT * FROM agent_sessions WHERE id = ?7
             ) s
             WHERE s.agent_type = 'session'
               AND (?8 IS NULL OR EXISTS (
                   SELECT 1 FROM agent_background_work w
                   WHERE w.session_id = s.id AND w.reader_id = ?8
               ))
         )
         WHERE mid_turn OR owes_resume
         ON CONFLICT(session_id) WHERE state = 'pending' DO UPDATE SET
             kind = excluded.kind,
             stopped_tasks = excluded.stopped_tasks,
             intent = CASE WHEN restart_continuations.intent = 'stop' THEN 'stop' ELSE excluded.intent END
         WHERE restart_continuations.kind = 'turn' AND excluded.kind = 'background'",
    )
    .bind(cause.as_str())
    .bind(intents.turn.as_str())
    .bind(intents.background.as_str())
    .bind(app_version)
    .bind(Kind::Turn.as_str())
    .bind(Kind::Background.as_str())
    .bind(session_id)
    .bind(reader_id)
    .execute(conn)
    .await?;
    Ok(result.rows_affected())
}

pub(super) async fn list_pending(
    pool: &SqlitePool,
) -> Result<Vec<PendingContinuation>, sqlx::Error> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!("{PENDING} ORDER BY rc.id")))
        .fetch_all(pool)
        .await
}

pub(super) async fn pending_for_session(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Option<PendingContinuation>, sqlx::Error> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "{PENDING} AND rc.session_id = ?"
    )))
    .bind(session_id)
    .fetch_optional(pool)
    .await
}

const PENDING: &str = "SELECT rc.id, rc.session_id, rc.app_version, rc.intent, rc.kind,
                s.feature_id, f.project_id, COALESCE(f.title, '') AS feature_title,
                (f.status = 'archived') AS feature_archived,
                (NULLIF(s.runtime_session_id, '') IS NOT NULL) AS has_resume_id,
                rc.stopped_tasks
         FROM restart_continuations rc
         JOIN agent_sessions s ON s.id = rc.session_id
         JOIN features f ON f.id = s.feature_id
         WHERE rc.state = 'pending'";

/// The session's status now. The pass reads it right before it touches the
/// transcript: something may have started a turn since the capture.
pub(super) async fn session_status(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<String, sqlx::Error> {
    sqlx::query_scalar("SELECT status FROM agent_sessions WHERE id = ?")
        .bind(session_id)
        .fetch_one(pool)
        .await
}

/// How many times a crash cut this conversation's turn off in the last
/// `window_minutes`. Feeds the loop guard.
pub(super) async fn recent_crashes(
    pool: &SqlitePool,
    session_id: i64,
    window_minutes: i64,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar(
        "SELECT COUNT(*) FROM restart_continuations
         WHERE session_id = ? AND cause = 'crash' AND intent = 'resume'
           AND captured_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)",
    )
    .bind(session_id)
    .bind(format!("-{window_minutes} minutes"))
    .fetch_one(pool)
    .await
}

pub(super) async fn resolve<'e>(
    executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>,
    id: i64,
    resolution: Resolution,
    reason: Option<&str>,
) -> Result<bool, sqlx::Error> {
    let result = sqlx::query(
        "UPDATE restart_continuations
         SET state = ?1, reason = ?2, resolved_at = ?3
         WHERE id = ?4 AND state = 'pending'
           AND (?1 <> 'resumed' OR (
               intent = 'resume'
               AND NOT EXISTS (SELECT 1 FROM agent_user_stops u WHERE u.session_id = restart_continuations.session_id)
               AND NOT EXISTS (
                   SELECT 1 FROM restart_quit_intent
                   WHERE CASE kind WHEN 'turn' THEN resume_turns ELSE resume_background_work END = 0
               )
           ))",
    )
    .bind(resolution.as_str())
    .bind(reason)
    .bind(chrono::Utc::now().to_rfc3339())
    .bind(id)
    .execute(executor)
    .await?;
    Ok(result.rows_affected() == 1)
}

/// A resume recorded before its prompt was sent, whose sending then failed.
pub(super) async fn fail_resumed(
    pool: &SqlitePool,
    id: i64,
    reason: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE restart_continuations SET state = 'failed', reason = ?
         WHERE id = ? AND state = 'resumed'",
    )
    .bind(reason)
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Mark the transcript as interrupted by a restart (or stopped by quitting),
/// once per continuation:
/// close the tool calls the restart killed, then add the marker. All of it is
/// written with the row that remembers it, so a pass that dies and runs again
/// never writes any of it twice.
pub(super) async fn write_marker(
    pool: &SqlitePool,
    continuation: &PendingContinuation,
) -> Result<Option<(i64, &'static str)>, sqlx::Error> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let marker: Option<(String, String)> = sqlx::query_as(
        "SELECT intent, kind FROM restart_continuations
         WHERE id = ? AND state = 'pending' AND marker_message_id IS NULL",
    )
    .bind(continuation.id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((intent, kind)) = marker else {
        tx.commit().await?;
        return Ok(None);
    };
    let stopped = intent == Intent::Stop.as_str();
    let marker = match (stopped, kind == Kind::Background.as_str()) {
        (true, true) => QUIT_BACKGROUND_MARKER_CONTENT,
        (true, false) => QUIT_MARKER_CONTENT,
        (false, true) => RESTART_BACKGROUND_MARKER_CONTENT,
        (false, false) => RESTART_MARKER_CONTENT,
    };
    let tool_interruption = if stopped {
        transcript::ToolInterruption::Quit
    } else {
        transcript::ToolInterruption::Restart
    };
    transcript::close_running_tool_calls(&mut tx, continuation.session_id, tool_interruption)
        .await?;
    let marker_id = transcript::insert_marker(&mut tx, continuation.session_id, marker).await?;
    sqlx::query("UPDATE restart_continuations SET marker_message_id = ? WHERE id = ?")
        .bind(marker_id)
        .bind(continuation.id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Some((marker_id, marker)))
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::domain::schedules::repository::test_support::fixture;

    pub(in crate::domain::restart_continuations) async fn session(
        pool: &SqlitePool,
        feature_id: i64,
        status: &str,
    ) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, runtime_session_id)
             VALUES (?, 'session', ?, 'runtime-1') RETURNING id",
        )
        .bind(feature_id)
        .bind(status)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    #[tokio::test]
    async fn capture_opens_one_continuation_per_running_session() {
        let (pool, _, feature_id) = fixture().await;
        let running = session(&pool, feature_id, "running").await;
        session(&pool, feature_id, "paused").await;

        let first = capture_running(&pool, Cause::Shutdown, Intent::Resume, Some("1.0.0")).await;
        let second = capture_running(&pool, Cause::Crash, Intent::Resume, None).await;

        assert_eq!(first.unwrap(), 1);
        assert_eq!(second.unwrap(), 0, "the open shutdown capture wins");
        let pending = list_pending(&pool).await.unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].session_id, running);
        assert_eq!(pending[0].app_version.as_deref(), Some("1.0.0"));
        assert!(pending[0].has_resume_id);
    }

    #[tokio::test]
    async fn a_resolved_continuation_lets_a_later_restart_capture_again() {
        let (pool, _, feature_id) = fixture().await;
        let running = session(&pool, feature_id, "running").await;
        capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();
        let id = list_pending(&pool).await.unwrap()[0].id;

        resolve(&pool, id, Resolution::Resumed, None).await.unwrap();
        assert!(list_pending(&pool).await.unwrap().is_empty());
        assert_eq!(
            capture_running(&pool, Cause::Crash, Intent::Resume, None)
                .await
                .unwrap(),
            1
        );
        assert_eq!(recent_crashes(&pool, running, 10).await.unwrap(), 2);
    }

    #[tokio::test]
    async fn only_crashes_count_toward_the_loop_guard() {
        let (pool, _, feature_id) = fixture().await;
        let running = session(&pool, feature_id, "running").await;
        for cause in [Cause::Shutdown, Cause::Crash] {
            capture_running(&pool, cause, Intent::Resume, None)
                .await
                .unwrap();
            let id = list_pending(&pool).await.unwrap()[0].id;
            resolve(&pool, id, Resolution::Resumed, None).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO restart_continuations (session_id, cause, captured_at, state)
             VALUES (?, 'crash', '2000-01-01T00:00:00.000Z', 'resumed')",
        )
        .bind(running)
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(recent_crashes(&pool, running, 10).await.unwrap(), 1);
    }

    #[tokio::test]
    async fn a_user_shell_command_is_not_an_agent_turn_to_resume() {
        let (pool, _, feature_id) = fixture().await;
        let shell = session(&pool, feature_id, "running").await;
        sqlx::query(
            r#"INSERT INTO agent_messages (session_id, role, message_type, tool_name, content)
               VALUES (?, 'assistant', 'tool_call', 'Bash',
                 '{"status":"running","__cadencr_user_shell":{"strategy":"cadencr_managed"}}')"#,
        )
        .bind(shell)
        .execute(&pool)
        .await
        .unwrap();
        let agent = session(&pool, feature_id, "running").await;

        assert_eq!(
            capture_running(&pool, Cause::Shutdown, Intent::Resume, None)
                .await
                .unwrap(),
            1
        );
        assert_eq!(list_pending(&pool).await.unwrap()[0].session_id, agent);
        assert_eq!(
            capture(
                &mut pool.acquire().await.unwrap(),
                Cause::Shutdown,
                Intent::Resume.into(),
                None,
                CaptureScope::Session(shell)
            )
            .await
            .unwrap(),
            0
        );
    }

    /// A `!` command marks its session `running`, but background work the
    /// agent left running still owes it a resume.
    #[tokio::test]
    async fn background_work_is_captured_next_to_a_user_shell_command() {
        let (pool, _, feature_id) = fixture().await;
        let shell = session(&pool, feature_id, "running").await;
        sqlx::query(
            r#"INSERT INTO agent_messages (session_id, role, message_type, tool_name, content)
               VALUES (?, 'assistant', 'tool_call', 'Bash',
                 '{"status":"running","__cadencr_user_shell":{"strategy":"cadencr_managed"}}')"#,
        )
        .bind(shell)
        .execute(&pool)
        .await
        .unwrap();
        super::super::record_background_work(&pool, shell, Some(chrono::Utc::now()))
            .await
            .unwrap();

        assert_eq!(
            capture_running(&pool, Cause::Crash, Intent::Resume, None)
                .await
                .unwrap(),
            1
        );
        assert!(list_pending(&pool).await.unwrap()[0].background_work());
    }

    #[tokio::test]
    async fn a_session_capture_only_opens_that_session() {
        let (pool, _, feature_id) = fixture().await;
        session(&pool, feature_id, "running").await;
        let late = session(&pool, feature_id, "running").await;

        assert_eq!(
            capture(
                &mut pool.acquire().await.unwrap(),
                Cause::Shutdown,
                Intent::Stop.into(),
                None,
                CaptureScope::Session(late)
            )
            .await
            .unwrap(),
            1
        );
        let pending = list_pending(&pool).await.unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].session_id, late);
        assert!(pending[0].stop_requested());
    }

    /// A crash after the Stop was recorded but before the turn ended leaves
    /// it `running`: it is not resumed. A turn started after the Stop (which
    /// forgets it) is, and so is one stopped by the machine going to sleep.
    #[tokio::test]
    async fn a_turn_the_user_stopped_is_not_captured_but_a_later_one_is() {
        let (pool, _, feature_id) = fixture().await;
        let stopped = session(&pool, feature_id, "running").await;
        let restarted = session(&pool, feature_id, "running").await;
        let slept = session(&pool, feature_id, "running").await;
        for id in [stopped, restarted] {
            super::super::record_user_stop(&pool, id, chrono::Utc::now())
                .await
                .unwrap();
        }
        super::super::mark_running_after_stop(&pool, restarted, super::super::TurnHandoff::Prompt)
            .await
            .unwrap();

        capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();

        let captured: Vec<i64> = list_pending(&pool)
            .await
            .unwrap()
            .iter()
            .map(|row| row.session_id)
            .collect();
        assert_eq!(captured, vec![restarted, slept]);
    }

    /// A record from before the user's Stop (a reader that decided just
    /// before it) is never resumed; one from a turn after it is.
    #[tokio::test]
    async fn background_work_recorded_before_a_user_stop_is_not_captured() {
        let (pool, _, feature_id) = fixture().await;
        let stopped = session(&pool, feature_id, "completed").await;
        let later = session(&pool, feature_id, "completed").await;
        let before_stop = chrono::Utc::now();
        super::super::record_user_stop(&pool, stopped, before_stop)
            .await
            .unwrap();
        super::super::record_user_stop(&pool, later, before_stop)
            .await
            .unwrap();
        // The racing reader's write lands after the Stop, dated before it.
        super::super::record_background_work(&pool, stopped, Some(before_stop))
            .await
            .unwrap();
        super::super::mark_running_after_stop(&pool, later, super::super::TurnHandoff::Prompt)
            .await
            .unwrap();
        sqlx::query("UPDATE agent_sessions SET status = 'completed' WHERE id = ?")
            .bind(later)
            .execute(&pool)
            .await
            .unwrap();
        let after_stop = before_stop + chrono::Duration::milliseconds(5);
        super::super::record_background_work(&pool, later, Some(after_stop))
            .await
            .unwrap();

        capture_running(&pool, Cause::Crash, Intent::Resume, None)
            .await
            .unwrap();

        let captured: Vec<i64> = list_pending(&pool)
            .await
            .unwrap()
            .iter()
            .map(|row| row.session_id)
            .collect();
        assert_eq!(captured, vec![later]);
    }

    /// Older desktop versions could choose different intents for each kind.
    #[tokio::test]
    async fn preserves_a_legacy_background_only_stop_intent() {
        let (pool, _, feature_id) = fixture().await;
        let mid_turn = session(&pool, feature_id, "running").await;
        let waiting = session(&pool, feature_id, "completed").await;
        super::super::record_background_work(&pool, waiting, Some(chrono::Utc::now()))
            .await
            .unwrap();
        let intents = Intents {
            turn: Intent::Resume,
            background: Intent::Stop,
        };

        capture_running(&pool, Cause::Shutdown, intents, None)
            .await
            .unwrap();

        let pending = list_pending(&pool).await.unwrap();
        let stops: Vec<(i64, bool)> = pending
            .iter()
            .map(|row| (row.session_id, row.stop_requested()))
            .collect();
        assert_eq!(stops, vec![(mid_turn, false), (waiting, true)]);
        // Its marker stays the background one, with its Resume button.
        write_marker(&pool, &pending[1]).await.unwrap();
        let marker: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(waiting)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(marker, QUIT_BACKGROUND_MARKER_CONTENT);
    }

    /// A conversation whose turn had ended but whose runtime still ran its
    /// background work is not `running`: only its record says a restart
    /// would leave it waiting forever.
    #[tokio::test]
    async fn background_work_is_captured_although_no_turn_is_running() {
        let (pool, _, feature_id) = fixture().await;
        let idle = session(&pool, feature_id, "completed").await;
        let waiting = session(&pool, feature_id, "completed").await;
        let mid_turn = session(&pool, feature_id, "running").await;
        for owed in [waiting, mid_turn] {
            super::super::record_background_work(&pool, owed, Some(chrono::Utc::now()))
                .await
                .unwrap();
        }

        assert_eq!(
            capture_running(&pool, Cause::Crash, Intent::Resume, None)
                .await
                .unwrap(),
            2
        );
        let pending = list_pending(&pool).await.unwrap();
        let kinds: Vec<(i64, bool)> = pending
            .iter()
            .map(|row| (row.session_id, row.background_work()))
            .collect();
        assert_eq!(kinds, vec![(waiting, true), (mid_turn, false)]);
        assert!(pending.iter().all(|row| row.session_id != idle));

        write_marker(&pool, &pending[0]).await.unwrap();
        let marker: String = sqlx::query_scalar(
            "SELECT content FROM agent_messages
             WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(waiting)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(marker, RESTART_BACKGROUND_MARKER_CONTENT);
    }

    /// The continuation keeps what the provider called the tasks a restart
    /// stopped, also when the turn it first captured had ended into them.
    #[tokio::test]
    async fn a_background_continuation_keeps_the_stopped_tasks() {
        let (pool, _, feature_id) = fixture().await;
        let waiting = session(&pool, feature_id, "completed").await;
        let mid_turn = session(&pool, feature_id, "running").await;
        let tasks = ["Run the tests".to_string()];
        for owed in [waiting, mid_turn] {
            let owed_work = Some((chrono::Utc::now(), &tasks[..]));
            super::super::write_background_work(&pool, owed, "reader", owed_work)
                .await
                .unwrap();
        }
        let stopped = || async {
            let mut stopped: Vec<(i64, Vec<String>)> = list_pending(&pool)
                .await
                .unwrap()
                .iter()
                .map(|row| {
                    (
                        row.session_id,
                        row.stopped_tasks().map(str::to_owned).collect(),
                    )
                })
                .collect();
            stopped.sort_unstable();
            stopped
        };

        capture_running(&pool, Cause::Shutdown, Intent::Resume, None)
            .await
            .unwrap();
        assert_eq!(
            stopped().await,
            [(waiting, tasks.to_vec()), (mid_turn, Vec::new())]
        );

        sqlx::query("UPDATE agent_sessions SET status = 'completed' WHERE id = ?")
            .bind(mid_turn)
            .execute(&pool)
            .await
            .unwrap();
        capture_running(&pool, Cause::Shutdown, Intent::Resume, None)
            .await
            .unwrap();
        assert_eq!(
            stopped().await,
            [(waiting, tasks.to_vec()), (mid_turn, tasks.to_vec())]
        );
    }

    #[tokio::test]
    async fn the_restart_marker_is_written_once() {
        let (pool, _, feature_id) = fixture().await;
        let running = session(&pool, feature_id, "running").await;
        capture_running(&pool, Cause::Shutdown, Intent::Resume, None)
            .await
            .unwrap();

        let pending = list_pending(&pool).await.unwrap().remove(0);
        write_marker(&pool, &pending).await.unwrap();
        let reloaded = list_pending(&pool).await.unwrap().remove(0);
        write_marker(&pool, &reloaded).await.unwrap();

        let markers: Vec<(String,)> = sqlx::query_as(
            "SELECT content FROM agent_messages
             WHERE session_id = ? AND message_type = 'turn_interrupted'",
        )
        .bind(running)
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(markers, vec![(RESTART_MARKER_CONTENT.to_string(),)]);
    }
}
