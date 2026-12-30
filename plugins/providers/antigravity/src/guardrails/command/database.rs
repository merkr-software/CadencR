//! `sqlite3`: the databases its arguments and its input name, and the
//! commands its shell runs.

use super::super::paths::{resolve_target, EvalVerdict};
use super::super::shell::Segment;
use super::code::stdin_texts;
use super::{EvalFrame, ShellEvaluator};

/// Dot-commands that start a program or replace a file.
const OPAQUE_COMMANDS: &[&str] = &[
    ".shell",
    ".system",
    ".output",
    ".once",
    ".import",
    ".backup",
    ".save",
    ".clone",
    ".log",
    ".excel",
    ".www",
    ".load",
    ".read",
    ".open",
    "edit(",
    "load_extension(",
    "writefile(",
];

impl ShellEvaluator<'_> {
    pub(super) fn evaluate_sqlite(
        &self,
        args: &[String],
        segment: Option<&Segment>,
        frame: EvalFrame<'_>,
    ) -> EvalVerdict {
        let read_only = args
            .iter()
            .any(|arg| matches!(arg.as_str(), "-readonly" | "--readonly"));
        let texts: Vec<&str> = args
            .iter()
            .map(String::as_str)
            .chain(stdin_texts(segment))
            .collect();
        let mut ask_user = frame.piped;
        for text in &texts {
            let lower = text.to_ascii_lowercase();
            ask_user |= OPAQUE_COMMANDS
                .iter()
                .any(|command| lower.contains(command));
            // The shell of sqlite may still attach or replace another file.
            if (!read_only || lower.contains("attach") || lower.contains(".backup"))
                && self.names_writable_database(text, frame)
            {
                return EvalVerdict::Deny(
                    "modifying CadencR's production database is forbidden".to_owned(),
                );
            }
            if let Some((_, command)) = lower
                .split_once(".shell ")
                .or_else(|| lower.split_once(".system "))
            {
                let command = command.lines().next().unwrap_or("");
                if let Some(denied) = self.deny_text(command, frame) {
                    return denied;
                }
            }
        }
        EvalVerdict::from_ask(ask_user)
    }

    fn names_writable_database(&self, text: &str, frame: EvalFrame<'_>) -> bool {
        text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ';' | '(' | ')'))
            .filter(|word| word.contains(['/', '~', '$']))
            .any(|word| {
                let (file, options) = word.split_once('?').unwrap_or((word, ""));
                let file = file.strip_prefix("file:").unwrap_or(file);
                !options.contains("mode=ro")
                    && resolve_target(file, frame.cwd, self.ctx.env).names_cadencr_db(self.ctx.env)
            })
    }
}
