//! A skill invocation saved with `--machine=auto` (a scheduled prompt whose
//! wizard left the machine to Auto) is resolved when it is sent: the caller
//! asks placement, then rewrites the flag to the chosen machine, or drops it
//! when this machine was chosen. The placement flags (`--worktree`) are
//! read against the machine finally named, as when typed.

use super::config::SkillConfig;
use super::invocation;

/// `--machine` value letting placement choose.
pub const AUTO_MACHINE: &str = "auto";

/// Whether `text` invokes a skill with `--machine=auto`.
pub fn asks_auto_machine(text: &str) -> bool {
    super::requested_machine(text).as_deref() == Some(AUTO_MACHINE)
}

/// The provider the invocation's `--provider` flag pins, if any.
pub fn requested_provider(text: &str) -> Option<String> {
    let (skill, rest) = invocation(text)?;
    SkillConfig::parse(rest, &skill.parameters)
        .0
        .provider()
        .map(str::to_string)
}

/// `text` with its `--machine` flags replaced by `--machine=<machine>`, or
/// removed for `None` (this machine). Unchanged without an invocation.
pub fn with_machine(text: &str, machine: Option<&str>) -> String {
    let Some((skill, rest)) = invocation(text) else {
        return text.to_string();
    };
    let (_, args) = SkillConfig::parse(rest, &skill.parameters);
    let head = &text[..text.len() - rest.len()];
    let flags = &rest[..rest.len() - args.len()];
    let mut tokens: Vec<String> = flags
        .split_whitespace()
        .filter(|token| !token.starts_with("--machine="))
        .map(str::to_string)
        .collect();
    if let Some(machine) = machine {
        tokens.push(format!("--machine={machine}"));
    }
    if !args.is_empty() {
        tokens.push(args.to_string());
    }
    if tokens.is_empty() {
        return head.to_string();
    }
    format!("{} {}", head.trim_end(), tokens.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    const AUTO: &str = "/cadencr:handoff --provider=codex --machine=auto --worktree=same finish it";

    #[test]
    fn auto_becomes_the_chosen_machine_or_disappears() {
        assert!(asks_auto_machine(AUTO));
        assert_eq!(requested_provider(AUTO).as_deref(), Some("codex"));
        let there = with_machine(AUTO, Some("0190f0a4-7d2c-7a51-8b23-5f0e3c9d1a42"));
        assert_eq!(
            there,
            "/cadencr:handoff --provider=codex --worktree=same \
             --machine=0190f0a4-7d2c-7a51-8b23-5f0e3c9d1a42 finish it"
        );
        assert_eq!(
            super::super::requested_machine(&there).as_deref(),
            Some("0190f0a4-7d2c-7a51-8b23-5f0e3c9d1a42")
        );
        let here = with_machine(AUTO, None);
        assert_eq!(
            here,
            "/cadencr:handoff --provider=codex --worktree=same finish it"
        );
        assert!(!asks_auto_machine(&here));
    }

    #[test]
    fn text_that_invokes_no_skill_or_names_a_machine_is_left_alone() {
        assert!(!asks_auto_machine("review --machine=auto"));
        assert_eq!(with_machine("plain text", Some("x")), "plain text");
        assert!(!asks_auto_machine("/cadencr:handoff --machine=abc go"));
    }
}
