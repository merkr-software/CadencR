//! Skills that put the same work to several sessions, each on a model of its
//! own: which ones, pinned with a repeated `--member=<provider>,<model>[,<thinking>]`.
//! The comma is outside the id charset, so a model id never needs escaping.

use serde::Serialize;
use utoipa::ToSchema;

use super::is_valid_flag_value;

/// What a skill of several members needs, and how it runs by default. There is
/// no upper bound: how many members and rounds to pay for is the user's call.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
pub struct SkillMembers {
    /// Below this there is nothing to compare.
    pub min: u8,
    /// Turns each member runs unless `--rounds` says otherwise.
    pub rounds: u32,
    /// Members are held to reading, as far as their provider allows.
    pub read_only: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct SkillMember {
    provider: String,
    model: String,
    thinking: Option<String>,
}

impl SkillMember {
    pub(super) fn parse(value: &str) -> Option<Self> {
        let mut parts = value.split(',');
        let mut part = || parts.next().filter(|part| is_valid_flag_value(part));
        let (provider, model) = (part()?.to_string(), part()?.to_string());
        let thinking = match parts.next() {
            Some(level) if is_valid_flag_value(level) => Some(level.to_string()),
            Some(_) => return None,
            None => None,
        };
        parts.next().is_none().then_some(Self {
            provider,
            model,
            thinking,
        })
    }
}

/// The value of a `--rounds` flag: at least one.
pub(super) fn parse_rounds(value: &str) -> Option<u32> {
    value.parse().ok().filter(|rounds| *rounds > 0)
}

/// A, B… Z, then AA, AB…: the name a member goes by in the brief and the report.
fn letter(index: usize) -> String {
    let last = char::from(b'A' + (index % 26) as u8);
    match index / 26 {
        0 => last.to_string(),
        rest => format!("{}{last}", letter(rest - 1)),
    }
}

/// How many rounds to run, always spelled out: the prompt names no number.
pub(super) fn render_rounds(rounds: u32) -> String {
    let turns = if rounds == 1 { "turn" } else { "turns" };
    format!(
        "## Rounds\n\n\
         **Rounds to run: {rounds}**, so {rounds} {turns} per member. Run exactly that many."
    )
}

/// The section naming the pinned members, or `None` when the agent picks them.
pub(super) fn render(members: &[SkillMember], needs: SkillMembers) -> Option<String> {
    if members.is_empty() {
        return None;
    }
    let min = usize::from(needs.min);
    if members.len() < min {
        return Some(format!(
            "## Members chosen by the user\n\n\
             The user pinned {} member and this workflow needs at least {min}. Spawn nothing: \
             say so and ask which other model to add.",
            members.len()
        ));
    }
    let lines: Vec<String> = members
        .iter()
        .enumerate()
        .map(|(index, member)| {
            let thinking = member
                .thinking
                .as_ref()
                .map(|level| format!(", `thinking_level`: `{level}`"))
                .unwrap_or_default();
            format!(
                "- **{}** — `provider`: `{}`, `model`: `{}`{thinking}",
                letter(index),
                member.provider,
                member.model
            )
        })
        .collect();
    Some(format!(
        "## Members chosen by the user\n\n\
         Spawn exactly these, one session each, with these values. Do not add, replace or \
         second-guess any:\n\n{}",
        lines.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEEDS: SkillMembers = SkillMembers {
        min: 2,
        rounds: 2,
        read_only: true,
    };

    fn members(values: &[&str]) -> Vec<SkillMember> {
        values
            .iter()
            .map(|value| SkillMember::parse(value).expect(value))
            .collect()
    }

    #[test]
    fn a_member_is_a_provider_a_model_and_an_optional_thinking_level() {
        let parsed = members(&[
            "claude_code,opus[1m],high",
            "opencode,openrouter/qwen:free",
            "codex_cli,gpt-6-luna",
        ]);
        assert_eq!(parsed[0].thinking.as_deref(), Some("high"));
        assert_eq!(parsed[1].model, "openrouter/qwen:free");
        assert_eq!(parsed[2].thinking, None);
        for refused in [
            "",
            "codex_cli",
            "codex_cli,",
            ",gpt",
            "codex_cli,gpt,",
            "codex_cli,gpt,high,more",
            "codex_cli,g`pt",
        ] {
            assert_eq!(SkillMember::parse(refused), None, "{refused}");
        }
    }

    #[test]
    fn members_are_lettered_in_order_with_only_what_was_pinned() {
        assert_eq!(render(&[], NEEDS), None);
        let section = render(
            &members(&["claude_code,haiku,low", "codex_cli,gpt-6-luna"]),
            NEEDS,
        )
        .unwrap();
        assert!(section.contains(
            "- **A** — `provider`: `claude_code`, `model`: `haiku`, `thinking_level`: `low`"
        ));
        assert!(section.ends_with("- **B** — `provider`: `codex_cli`, `model`: `gpt-6-luna`"));
    }

    #[test]
    fn too_few_members_spawn_nothing_and_there_is_no_upper_bound() {
        let alone = render(&members(&["claude_code,haiku"]), NEEDS).unwrap();
        assert!(alone.contains("Spawn nothing"));
        assert!(!alone.contains("**A**"));
        let crowd = render(&members(&["claude_code,haiku"; 28]), NEEDS).unwrap();
        assert_eq!(crowd.matches("`model`: `haiku`").count(), 28);
        assert!(crowd.contains("**Z**") && crowd.contains("**AA**") && crowd.ends_with("`haiku`"));
        assert!(crowd.contains("- **AB** — "));
    }

    #[test]
    fn rounds_are_a_positive_count_told_as_turns_per_member() {
        assert_eq!(parse_rounds("5"), Some(5));
        for refused in ["0", "-1", "two", "1.5"] {
            assert_eq!(parse_rounds(refused), None, "{refused}");
        }
        assert!(render_rounds(1).contains("**Rounds to run: 1**, so 1 turn per member"));
        assert!(render_rounds(3).contains("**Rounds to run: 3**, so 3 turns per member"));
    }
}
