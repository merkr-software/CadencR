//! `git clone --progress` output: the stage and percent it reports, and the
//! tail kept for the error card.
//!
//! Git redraws a progress line with `\r` and ends it with `\n`; the tail keeps
//! only the last drawing of each line, so a long transfer does not flood it.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

const TAIL_LINES: usize = 40;
const LINE_CHARS: usize = 400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneStage {
    /// Waiting for git to reach the remote.
    Connecting,
    /// The remote enumerates, counts and compresses objects.
    Preparing,
    Receiving,
    Resolving,
    CheckingOut,
    /// Git is done; Cadencr registers the project and applies its settings.
    Registering,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CloneProgress {
    pub stage: CloneStage,
    /// The stage's own percent, when git reports one.
    pub percent: Option<u8>,
    /// Transfer size and rate while receiving (`12.40 MiB | 3.10 MiB/s`).
    pub transfer: Option<String>,
}

impl CloneProgress {
    pub fn starting() -> Self {
        Self {
            stage: CloneStage::Connecting,
            percent: None,
            transfer: None,
        }
    }
}

/// What one line of progress says, if it is a progress line.
pub fn parse_line(line: &str) -> Option<CloneProgress> {
    let line = line.trim();
    let line = line.strip_prefix("remote:").map_or(line, str::trim);
    let (label, rest) = line.split_once(':')?;
    let stage = match label.trim() {
        "Enumerating objects" | "Counting objects" | "Compressing objects" | "Total" => {
            CloneStage::Preparing
        }
        "Receiving objects" => CloneStage::Receiving,
        "Resolving deltas" => CloneStage::Resolving,
        "Updating files" | "Checking out files" => CloneStage::CheckingOut,
        _ => return None,
    };
    let percent = rest
        .split_once('%')
        .and_then(|(before, _)| before.trim().parse::<u8>().ok())
        .map(|p| p.min(100));
    let transfer = (stage == CloneStage::Receiving)
        .then(|| {
            rest.split_once("),")
                .map(|(_, t)| t.trim().trim_end_matches(", done.").to_string())
        })
        .flatten()
        .filter(|t| !t.is_empty());
    Some(CloneProgress {
        stage,
        percent,
        transfer,
    })
}

/// Git's output as a terminal would show it at the end, bounded.
#[derive(Debug, Default)]
pub struct OutputTail {
    lines: VecDeque<String>,
    /// The line being written.
    current: String,
    /// `current`'s length in characters, so capping it stays O(1) a char.
    current_chars: usize,
    /// The last drawing of a line git redraws (ended by `\r`).
    redrawn: String,
}

impl OutputTail {
    /// Feed a chunk; returns the lines it completed or redrew, for progress.
    pub fn push(&mut self, chunk: &str) -> Vec<String> {
        let mut drawn = Vec::new();
        for ch in chunk.chars() {
            match ch {
                '\r' => {
                    self.current_chars = 0;
                    self.redrawn = std::mem::take(&mut self.current);
                    drawn.push(self.redrawn.clone());
                }
                '\n' => {
                    self.current_chars = 0;
                    let mut line = std::mem::take(&mut self.current);
                    if line.is_empty() {
                        line = std::mem::take(&mut self.redrawn);
                    }
                    self.redrawn.clear();
                    drawn.push(line.clone());
                    self.commit(line);
                }
                _ if self.current_chars < LINE_CHARS => {
                    self.current_chars += 1;
                    self.current.push(ch);
                }
                _ => {}
            }
        }
        drawn.retain(|line| !line.trim().is_empty());
        drawn
    }

    fn commit(&mut self, line: String) {
        if line.trim().is_empty() {
            return;
        }
        if self.lines.len() == TAIL_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(line);
    }

    pub fn text(&self) -> String {
        let open = if self.current.trim().is_empty() {
            &self.redrawn
        } else {
            &self.current
        };
        let mut lines: Vec<&str> = self.lines.iter().map(String::as_str).collect();
        if !open.trim().is_empty() {
            lines.push(open);
        }
        lines.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_lines_give_stage_percent_and_transfer() {
        let cases = [
            ("Cloning into 'r'...", None),
            (
                "remote: Enumerating objects: 1234, done.",
                Some((CloneStage::Preparing, None)),
            ),
            (
                "remote: Counting objects:  50% (10/20)",
                Some((CloneStage::Preparing, Some(50))),
            ),
            (
                "remote: Compressing objects: 100% (5/5), done.",
                Some((CloneStage::Preparing, Some(100))),
            ),
            (
                "Receiving objects:  45% (450/1000), 1.20 MiB | 2.40 MiB/s",
                Some((CloneStage::Receiving, Some(45))),
            ),
            (
                "Resolving deltas:  20% (1/5)",
                Some((CloneStage::Resolving, Some(20))),
            ),
            (
                "Updating files:  99% (99/100)",
                Some((CloneStage::CheckingOut, Some(99))),
            ),
            ("fatal: repository not found", None),
        ];
        for (line, expected) in cases {
            assert_eq!(
                parse_line(line).map(|p| (p.stage, p.percent)),
                expected,
                "{line}"
            );
        }
        assert_eq!(
            parse_line("Receiving objects:  45% (450/1000), 1.20 MiB | 2.40 MiB/s")
                .unwrap()
                .transfer
                .as_deref(),
            Some("1.20 MiB | 2.40 MiB/s")
        );
    }

    #[test]
    fn the_tail_keeps_the_last_drawing_of_each_line() {
        let mut tail = OutputTail::default();
        tail.push("Cloning into 'r'...\n");
        let drawn = tail.push("Receiving objects:  10% (1/10)\rReceiving objects:  50% (5/10)\r");
        assert_eq!(drawn.len(), 2);
        tail.push("Receiving objects: 100% (10/10), done.\n");
        tail.push("Resolving deltas:  50% (1/2)\r");
        assert!(tail.text().ends_with("Resolving deltas:  50% (1/2)"));
        tail.push("Resolving deltas: 100% (2/2), done.\n");
        tail.push("fatal: boom\n");
        assert_eq!(
            tail.text(),
            "Cloning into 'r'...\nReceiving objects: 100% (10/10), done.\n\
             Resolving deltas: 100% (2/2), done.\nfatal: boom"
        );
    }

    #[test]
    fn the_tail_is_bounded() {
        let mut tail = OutputTail::default();
        for n in 0..100 {
            tail.push(&format!("line {n}\n"));
        }
        tail.push(&"x".repeat(5000));
        let text = tail.text();
        assert_eq!(text.lines().count(), TAIL_LINES + 1);
        assert!(text.starts_with("line 60\n"));
        assert_eq!(text.lines().last().unwrap().len(), LINE_CHARS);
    }
}
