//! The goal of a Claude Code session (`/goal`). The CLI answers no request
//! about it and its stream says nothing when it is met, but it records each
//! change in the session's transcript as a `goal_status` attachment: that
//! record is read after the messages that can follow a change.

use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::PathBuf;
use std::time::Duration;

use cadencr_agent_api::adapter::{GoalAction, GoalControl, GoalStatus, RuntimeEvent, RuntimeGoal};
use cadencr_agent_api::discard::IgnoreClosed;
use claude_agent_sdk_rs::{SdkMessage, SystemMessage};
use serde_json::Value;
use tokio::sync::watch;

use super::stop_escalation::RuntimeEventSender;

pub(super) const COMMAND: &str = "/goal";
const CLEAR_PROMPT: &str = "/goal clear";
pub(super) const SYNTHETIC_MODEL: &str = "<synthetic>";
/// The CLI writes its transcript behind its stream, a new goal included: it is
/// read again this long after each message.
const REREAD_AFTER: [Duration; 3] = [
    Duration::from_millis(100),
    Duration::from_millis(500),
    Duration::from_secs(2),
];
/// How long the end of a turn waits to be told after the goal it reached: an
/// agent nobody views is closed at the end of its turn, and says no more.
const REACHED_WITHIN: Duration = Duration::from_millis(700);

/// The session to read when `message` can follow a change of its goal: the
/// answer to a `/goal` command, a check that sent the agent back to work, or
/// the end of a turn. A turn's `init` covers a goal the CLI restored. A check
/// comes as a user message, whose `isSynthetic` is not the `is_synthetic` the
/// SDK reads: every one of the main thread counts.
fn may_follow_a_change(message: &SdkMessage) -> Option<&str> {
    match message {
        SdkMessage::System(SystemMessage::Init { session_id, .. })
        | SdkMessage::Result { session_id, .. }
        | SdkMessage::User {
            session_id,
            parent_tool_use_id: None,
            ..
        } => Some(session_id),
        SdkMessage::Assistant {
            session_id,
            message,
            parent_tool_use_id: None,
            ..
        } if message.model == SYNTHETIC_MODEL => Some(session_id),
        _ => None,
    }
}

/// Follows the goal of the session whose messages it is shown.
pub(super) struct GoalWatch {
    messages: watch::Sender<Option<String>>,
    /// Whether the last goal told is still being worked on.
    active: watch::Receiver<bool>,
}

impl GoalWatch {
    /// Reports go to `events`, a weak sender: the watch never holds the
    /// session's stream open. Nothing is followed without `transcripts`.
    pub(super) fn start(transcripts: Option<PathBuf>, events: RuntimeEventSender) -> Self {
        let (messages, rx) = watch::channel(None);
        let (tell_active, active) = watch::channel(false);
        if let Some(transcripts) = transcripts {
            tokio::spawn(follow(transcripts, events, rx, tell_active));
        }
        Self { messages, active }
    }

    /// Before `message` is passed on.
    pub(super) async fn observe(&self, message: &SdkMessage) {
        let Some(session_id) = may_follow_a_change(message) else {
            return;
        };
        self.messages.send_replace(Some(session_id.to_string()));
        // A turn stopped or failed has not reached it.
        if matches!(message, SdkMessage::Result { is_error, .. } if !is_error) {
            let mut active = self.active.clone();
            tokio::select! {
                told = active.wait_for(|active| !active) => told.ignore_closed(),
                () = tokio::time::sleep(REACHED_WITHIN) => {}
            }
        }
    }
}

async fn follow(
    transcripts: PathBuf,
    events: RuntimeEventSender,
    mut messages: watch::Receiver<Option<String>>,
    tell_active: watch::Sender<bool>,
) {
    let mut log: Option<(String, GoalLog)> = None;
    while messages.changed().await.is_ok() {
        for wait in std::iter::once(Duration::ZERO).chain(REREAD_AFTER) {
            tokio::select! {
                () = tokio::time::sleep(wait) => {}
                // Another message came: start over from it.
                changed = messages.changed(), if !wait.is_zero() => {
                    if changed.is_err() {
                        return;
                    }
                    messages.mark_changed();
                    break;
                }
            }
            let Some(session_id) = messages.borrow_and_update().clone() else {
                break;
            };
            let current = match log.take() {
                Some((read, current)) if read == session_id => current,
                _ => GoalLog::new(transcripts.join(format!("{session_id}.jsonl"))),
            };
            let Ok((current, change)) = tokio::task::spawn_blocking(move || {
                let mut current = current;
                let change = current.read_change();
                (current, change)
            })
            .await
            else {
                return;
            };
            log = Some((session_id.clone(), current));
            if let Some(goal) = change {
                let active = goal
                    .as_ref()
                    .is_some_and(|goal| goal.status == GoalStatus::Active);
                let Some(events) = events.upgrade() else {
                    return;
                };
                let event = RuntimeEvent::goal_updated_event(Some(session_id), goal);
                if events.send(Ok(event)).await.is_err() {
                    return;
                }
                tell_active.send_replace(active);
            }
        }
    }
}

/// What a transcript says of its session's goal, read as it grows.
struct GoalLog {
    path: PathBuf,
    read_to: u64,
    goal: Option<RuntimeGoal>,
    /// The first reading is always reported: Cadencr may remember another.
    reported: bool,
}

impl GoalLog {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            read_to: 0,
            goal: None,
            reported: false,
        }
    }

    /// Read what was written since the last call; `Some` when the goal is not
    /// the one reported before.
    fn read_change(&mut self) -> Option<Option<RuntimeGoal>> {
        let before = self.goal.clone();
        if let Err(error) = self.read_on() {
            // Not written yet: the CLI creates it with the first prompt.
            if error.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(%error, path = %self.path.display(), "Claude transcript not read");
            }
            return None;
        }
        let changed = !self.reported || self.goal != before;
        self.reported = true;
        changed.then(|| self.goal.clone())
    }

    fn read_on(&mut self) -> std::io::Result<()> {
        let mut file = std::fs::File::open(&self.path)?;
        file.seek(SeekFrom::Start(self.read_to))?;
        // The first reading goes through the whole conversation.
        let mut reader = BufReader::with_capacity(256 * 1024, file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let read = reader.read_until(b'\n', &mut line)?;
            // A line still being written is read whole the next time.
            if line.last() != Some(&b'\n') {
                return Ok(());
            }
            self.read_to += read as u64;
            if let Some(record) = goal_record(&line) {
                self.goal = goal_of(&record);
            }
        }
    }
}

/// The `goal_status` record a transcript line holds. The words can also be in
/// a message or a file the agent read.
fn goal_record(line: &[u8]) -> Option<Value> {
    let line = std::str::from_utf8(line).ok()?;
    if !line.contains("\"goal_status\"") {
        return None;
    }
    let mut line: Value = serde_json::from_str(line).ok()?;
    let of_the_session = line["type"] == "attachment" && line["isSidechain"] != true;
    let attachment = line["attachment"].take();
    (of_the_session && attachment["type"] == "goal_status").then_some(attachment)
}

/// `None` for the record of a goal the user cleared.
fn goal_of(record: &Value) -> Option<RuntimeGoal> {
    let objective = record["condition"].as_str()?;
    let met = record["met"].as_bool()?;
    if met && record["sentinel"] == true {
        return None;
    }
    let (status, controls) = if met {
        (GoalStatus::Complete, Vec::new())
    } else if record["failed"] == true {
        // The check judged it out of reach: the CLI has already dropped it.
        (GoalStatus::Blocked, Vec::new())
    } else {
        // The CLI can only forget a goal, and only when told by a prompt.
        let stop = GoalControl::prompt(GoalAction::Stop, CLEAR_PROMPT);
        (GoalStatus::Active, vec![stop])
    };
    Some(
        RuntimeGoal::builder(objective, status)
            .maybe_note(record["reason"].as_str().map(ToOwned::to_owned))
            .maybe_tokens_used(record["tokens"].as_u64())
            .maybe_time_used_seconds(record["durationMs"].as_u64().map(|ms| ms / 1000))
            .controls(controls)
            .build(),
    )
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use serde_json::json;
    use tokio::sync::mpsc;

    use super::*;

    fn record(attachment: Value) -> String {
        format!(
            "{}\n",
            json!({ "type": "attachment", "attachment": attachment })
        )
    }

    fn set() -> String {
        record(
            json!({ "type": "goal_status", "met": false, "sentinel": true, "condition": "ship" }),
        )
    }

    fn not_met() -> String {
        record(
            json!({ "type": "goal_status", "met": false, "condition": "ship", "reason": "tests fail" }),
        )
    }

    fn met() -> String {
        record(json!({
            "type": "goal_status", "met": true, "condition": "ship", "reason": "all green",
            "iterations": 2, "durationMs": 61_500, "tokens": 900
        }))
    }

    fn failed() -> String {
        record(json!({
            "type": "goal_status", "met": false, "failed": true, "condition": "ship",
            "reason": "no access", "iterations": 3, "durationMs": 9_000, "tokens": 400
        }))
    }

    fn cleared() -> String {
        record(json!({ "type": "goal_status", "met": true, "sentinel": true, "condition": "ship" }))
    }

    /// Records as Claude Code 2.1.357 writes them.
    #[test]
    fn follows_a_goal_through_its_transcript() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let mut log = GoalLog::new(file.path().to_path_buf());
        assert_eq!(log.read_change(), Some(None), "the first reading is told");
        assert_eq!(log.read_change(), None);

        file.write_all(set().as_bytes()).unwrap();
        let goal = log.read_change().unwrap().unwrap();
        assert_eq!((goal.status, goal.tokens_used), (GoalStatus::Active, None));
        assert_eq!(goal.controls[0].prompt.as_deref(), Some("/goal clear"));

        let checked = not_met();
        let (start, end) = checked.split_at(40);
        file.write_all(start.as_bytes()).unwrap();
        assert_eq!(log.read_change(), None, "half a line says nothing yet");
        file.write_all(end.as_bytes()).unwrap();
        let goal = log.read_change().unwrap().unwrap();
        assert_eq!(goal.note.as_deref(), Some("tests fail"));

        file.write_all(met().as_bytes()).unwrap();
        let goal = log.read_change().unwrap().unwrap();
        assert_eq!(goal.status, GoalStatus::Complete);
        assert_eq!(
            (goal.tokens_used, goal.time_used_seconds),
            (Some(900), Some(61))
        );
        assert!(goal.controls.is_empty());

        file.write_all((set() + &failed()).as_bytes()).unwrap();
        let goal = log.read_change().unwrap().unwrap();
        assert_eq!(goal.status, GoalStatus::Blocked);
        assert_eq!(goal.note.as_deref(), Some("no access"));
        assert!(goal.controls.is_empty(), "/goal clear finds none any more");

        file.write_all((set() + &cleared()).as_bytes()).unwrap();
        assert_eq!(log.read_change(), Some(None));
    }

    #[test]
    fn words_about_a_goal_are_not_a_goal() {
        let said = json!({ "type": "user", "message": { "content": "a \"goal_status\" record" } });
        assert_eq!(goal_record(said.to_string().as_bytes()), None);
        let sidechain = json!({
            "type": "attachment", "isSidechain": true,
            "attachment": { "type": "goal_status", "met": false, "condition": "x" }
        });
        assert_eq!(goal_record(sidechain.to_string().as_bytes()), None);
    }

    /// The messages as Claude Code 2.1.357 sends them: a whole goal runs in
    /// one turn, so its checks are the only news before the end.
    #[test]
    fn a_check_that_sends_the_agent_back_to_work_is_followed() {
        let user = |parent: Option<&str>| -> SdkMessage {
            serde_json::from_value(json!({
                "type": "user", "session_id": "s", "uuid": "u", "parent_tool_use_id": parent,
                "message": { "role": "user", "content": [
                    { "type": "text", "text": "Stop hook feedback:\n[ship]: tests fail" }
                ] },
                "isSynthetic": true, "goal_not_met": true
            }))
            .unwrap()
        };
        assert_eq!(may_follow_a_change(&user(None)), Some("s"));
        assert_eq!(may_follow_a_change(&user(Some("sub-agent"))), None);
    }

    /// The CLI can end a turn before it writes that the goal is met.
    #[tokio::test]
    async fn reads_again_a_transcript_written_after_the_message() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let (tx, mut rx) = mpsc::channel(8);
        let goals = GoalWatch::start(Some(dir.path().to_path_buf()), tx.downgrade());
        goals.messages.send_replace(Some("s".into()));
        let mut status = async || {
            let event = rx.recv().await.unwrap().unwrap();
            event.goal_update().unwrap().unwrap().status
        };
        tokio::time::sleep(Duration::from_millis(100)).await;
        std::fs::write(&path, set()).unwrap();
        assert_eq!(status().await, GoalStatus::Active);
        let mut file = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap();
        file.write_all(met().as_bytes()).unwrap();
        assert_eq!(status().await, GoalStatus::Complete);
    }

    /// The agent of a conversation nobody views is closed as soon as its turn
    /// has ended: a goal told after that would stay "active" for good.
    #[tokio::test]
    async fn a_turn_ends_after_the_goal_it_reached_is_told() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        std::fs::write(&path, set()).unwrap();
        let (tx, mut rx) = mpsc::channel(8);
        let goals = GoalWatch::start(Some(dir.path().to_path_buf()), tx.downgrade());
        let end = |is_error: bool| -> SdkMessage {
            let subtype = if is_error { "error" } else { "success" };
            serde_json::from_value(json!({
                "type": "result", "subtype": subtype, "is_error": is_error, "session_id": "s"
            }))
            .unwrap()
        };
        goals.observe(&end(true)).await;
        let mut status = async || {
            let event = rx.recv().await.unwrap().unwrap();
            event.goal_update().unwrap().unwrap().status
        };
        assert_eq!(status().await, GoalStatus::Active);
        let write_late = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            let mut file = std::fs::OpenOptions::new()
                .append(true)
                .open(&path)
                .unwrap();
            file.write_all(met().as_bytes()).unwrap();
        };

        let reached = end(false);
        tokio::join!(goals.observe(&reached), write_late);

        assert_eq!(
            rx.try_recv()
                .expect("told before the end")
                .unwrap()
                .goal_update()
                .unwrap()
                .unwrap()
                .status,
            GoalStatus::Complete
        );
    }
}
