//! One run of the project's setup commands: what it runs and when it started,
//! recorded with its state so every device can show which command is under way.

use serde::{Deserialize, Serialize};
use sqlx::{Executor, Sqlite};

/// The feature setting a run is recorded under, as JSON.
pub(super) const SETUP_RUN_SETTING: &str = "worktree_setup_run";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct SetupRun {
    /// The commands in order, each one line of the setting. The script echoes
    /// `$ <command>` before running it, which tells how far the run is.
    pub commands: Vec<String>,
    /// Epoch ms, on this machine's clock.
    pub started_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at_ms: Option<i64>,
    /// Index of the last command started, once the log was read for it.
    /// Clients cannot always tell: they get the end of a long log only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reached: Option<usize>,
}

impl SetupRun {
    /// A run of the setting `commands` starting now.
    pub fn starting(commands: &str) -> Self {
        Self {
            commands: command_lines(commands)
                .map(|command| command.trim_end().to_string())
                .collect(),
            started_at_ms: now_ms(),
            ended_at_ms: None,
            reached: None,
        }
    }

    /// Read in the whole `log` which command the run got to, from what the
    /// script echoes. A command run twice is told apart by its place. The echo
    /// ends its line, but only starts it when the command before it ended its
    /// own output with a newline.
    pub fn follow(&mut self, log: &str) {
        for line in log.lines().filter(|line| line.contains("$ ")) {
            let line = line.trim_end();
            let next = self.reached.map_or(0, |reached| reached + 1);
            if let Some(offset) = self.commands.iter().skip(next).position(|command| {
                line.strip_suffix(command.as_str())
                    .is_some_and(|before| before.ends_with("$ "))
            }) {
                self.reached = Some(next + offset);
            }
        }
    }
}

/// The commands of the `setup_worktree` setting: its non-blank lines.
pub(super) fn command_lines(commands: &str) -> impl Iterator<Item = &str> {
    commands.lines().filter(|line| !line.trim().is_empty())
}

pub(super) fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The feature's last recorded run. A worktree set up before runs were
/// recorded has none.
pub(super) async fn recorded_run(
    db: impl Executor<'_, Database = Sqlite>,
    feature_id: i64,
) -> Result<Option<SetupRun>, String> {
    sqlx::query_scalar::<_, String>(
        "SELECT value FROM feature_settings WHERE feature_id = ? AND key = ?",
    )
    .bind(feature_id)
    .bind(SETUP_RUN_SETTING)
    .fetch_optional(db)
    .await
    .map_err(|error| error.to_string())?
    .map(|json| {
        serde_json::from_str(&json)
            .map_err(|error| format!("Failed to read the worktree setup run: {error}"))
    })
    .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_the_echoed_commands_through_the_log() {
        // A space left at a line's end is no part of the command shown.
        let mut run = SetupRun::starting("pnpm i \npnpm build\ncp .env .\npnpm build");
        run.follow("(eval):1: shell noise");
        assert_eq!(run.reached, None);
        run.follow("$ pnpm i \nok\n$ npm run other\n$ pnpm build\r\n");
        assert_eq!(run.reached, Some(1));
        // A command that leaves its last line open is followed on that line.
        run.follow("$ cp .env .\ncopied$ pnpm build\nboom");
        assert_eq!(run.reached, Some(3));
    }
}
