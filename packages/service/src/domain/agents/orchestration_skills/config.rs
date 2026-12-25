//! The session configuration a user pins for a spawning virtual skill.
//!
//! The composer's skill wizard writes the choices as leading `--key=value`
//! flags right after the command (`/cadencr:review --model=… branch`), which
//! keeps them visible in the transcript and lets a power user type them by
//! hand. Expansion strips the flags from `$ARGUMENTS` and appends a section the
//! agent must honor in every `project_spawn_session` call.

use serde::Serialize;
use utoipa::ToSchema;

use super::is_valid_flag_value;
use super::machines::SkillMachines;
use super::members::{self, SkillMember, SkillMembers};

/// Where a spawned session works, relative to the invoking conversation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SkillWorktree {
    /// The invoking conversation's own worktree (sees its uncommitted work).
    Same,
    /// A fresh worktree on a new branch forked from the current one.
    New,
    /// The project's main checkout, without a worktree.
    Project,
    /// On another machine: the branch this conversation pushed, in a worktree
    /// of its own there (the cross-machine stand-in for `Same`).
    Pushed,
}

impl SkillWorktree {
    fn flag_value(self) -> &'static str {
        match self {
            Self::Same => "same",
            Self::New => "new",
            Self::Project => "project",
            Self::Pushed => "pushed",
        }
    }

    pub(crate) fn from_flag(value: &str) -> Option<Self> {
        [Self::Same, Self::New, Self::Project, Self::Pushed]
            .into_iter()
            .find(|worktree| worktree.flag_value() == value)
    }

    fn spawn_branch(self) -> &'static str {
        match self {
            Self::Same => {
                "`{ \"mode\": \"reuse_worktree\", \"reuse_branch\": \"<current branch>\" }` \
                 — the same worktree as this conversation"
            }
            Self::New => {
                "`{ \"mode\": \"new_worktree\", \"base\": \"<current branch>\" }` \
                 — a fresh worktree on a new branch from the current one"
            }
            Self::Project => "`{ \"mode\": \"none\" }` — the project's main checkout, no worktree",
            Self::Pushed => {
                "`{ \"mode\": \"pushed_branch\", \"reuse_branch\": \"<current branch>\" }` \
                 — the branch this conversation pushed, in its own worktree on the target machine"
            }
        }
    }

    /// The placement on the chosen machine: this conversation's worktree does
    /// not exist on another one, and a pushed branch means nothing here.
    fn on(self, crosses: bool) -> Self {
        match (self, crosses) {
            (Self::Same, true) => Self::Pushed,
            (Self::Pushed, false) => Self::Same,
            (worktree, _) => worktree,
        }
    }
}

/// What a skill lets the user configure before it runs. A skill with no
/// parameters gets no wizard.
#[derive(Debug, Clone, Copy)]
pub struct SkillParameters {
    /// Provider, model, thinking level and permission mode of spawned sessions.
    pub agent: bool,
    /// Offered worktree placements; the first is the skill's default. The
    /// wizard only shows a choice when there are at least two.
    pub worktrees: &'static [SkillWorktree],
    /// The placements offered when the session runs on another machine of the
    /// mesh, the default first. Empty: the skill has no machine choice.
    pub machine_worktrees: &'static [SkillWorktree],
    /// Several sessions, each on its own model, in place of `agent`.
    pub members: Option<SkillMembers>,
}

impl SkillParameters {
    pub const NONE: Self = Self {
        agent: false,
        worktrees: &[],
        machine_worktrees: &[],
        members: None,
    };

    pub fn offers_machine(&self) -> bool {
        !self.machine_worktrees.is_empty()
    }

    pub fn is_empty(&self) -> bool {
        !self.agent && self.members.is_none() && self.worktrees.len() < 2
    }
}

/// The values parsed from an invocation's leading flags.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct SkillConfig {
    provider: Option<String>,
    model: Option<String>,
    thinking: Option<String>,
    mode: Option<String>,
    worktree: Option<SkillWorktree>,
    machine: Option<String>,
    /// The skill's placement on another machine when none is chosen.
    machine_default: Option<SkillWorktree>,
    members: Vec<SkillMember>,
    rounds: Option<u32>,
}

impl SkillConfig {
    /// Consume the leading `--key=value` flags `parameters` allows, returning
    /// the configuration and the remaining argument text. Parsing stops at the
    /// first token that isn't an allowed flag, so free-form arguments that
    /// merely contain `--` pass through untouched. A repeated flag keeps its
    /// last value, except `--member`, which adds one.
    pub(super) fn parse<'a>(args: &'a str, parameters: &SkillParameters) -> (Self, &'a str) {
        let mut config = Self {
            machine_default: parameters.machine_worktrees.first().copied(),
            ..Self::default()
        };
        let mut rest = args.trim_start();
        while let Some(flag) = rest.strip_prefix("--") {
            let end = flag.find(char::is_whitespace).unwrap_or(flag.len());
            let Some((key, value)) = flag[..end].split_once('=') else {
                break;
            };
            if value.is_empty() || !config.set(key, value, parameters) {
                break;
            }
            rest = flag[end..].trim_start();
        }
        (config, rest)
    }

    fn set(&mut self, key: &str, value: &str, parameters: &SkillParameters) -> bool {
        if parameters.members.is_some() && matches!(key, "member" | "rounds") {
            return self.set_members(key, value);
        }
        // Values land in the prompt inside code spans the agent must obey: only
        // id-shaped values (`opus[1m]`, `anthropic/claude-x`, `acceptEdits`).
        if !is_valid_flag_value(value) {
            return false;
        }
        let value = value.to_string();
        match key {
            "provider" if parameters.agent => self.provider = Some(value),
            "model" if parameters.agent => self.model = Some(value),
            "thinking" if parameters.agent => self.thinking = Some(value),
            "mode" if parameters.agent => self.mode = Some(value),
            "worktree" => match SkillWorktree::from_flag(&value) {
                Some(worktree)
                    if parameters.worktrees.contains(&worktree)
                        || parameters.machine_worktrees.contains(&worktree) =>
                {
                    self.worktree = Some(worktree)
                }
                _ => return false,
            },
            "machine" if parameters.offers_machine() => self.machine = Some(value),
            _ => return false,
        }
        true
    }

    /// The flags of a skill that takes several members.
    fn set_members(&mut self, key: &str, value: &str) -> bool {
        if key == "rounds" {
            let rounds = members::parse_rounds(value).filter(|_| is_valid_flag_value(value));
            self.rounds = rounds.or(self.rounds);
            return rounds.is_some();
        }
        let member = SkillMember::parse(value);
        let valid = member.is_some();
        self.members.extend(member);
        valid
    }

    /// The provider `--provider` pinned.
    pub(super) fn provider(&self) -> Option<&str> {
        self.provider.as_deref()
    }

    /// The machine id `--machine` named, for the caller to resolve.
    pub(super) fn machine(&self) -> Option<&str> {
        self.machine.as_deref()
    }

    /// The members `--member` pinned and the rounds they run, for a skill that
    /// takes several.
    pub(super) fn render_members(&self, parameters: &SkillParameters) -> Option<String> {
        let needs = parameters.members?;
        let rounds = members::render_rounds(self.rounds.unwrap_or(needs.rounds));
        Some(match members::render(&self.members, needs) {
            Some(pinned) => format!("{pinned}\n\n{rounds}"),
            None => rounds,
        })
    }

    /// The section appended to the expanded prompt, or `None` when nothing
    /// was pinned. `machines` resolves `--machine`; without it the id alone is
    /// named.
    pub(super) fn render(&self, machines: Option<&SkillMachines>) -> Option<String> {
        let mut lines = Vec::new();
        let mut push = |parameter: &str, value: &Option<String>| {
            if let Some(value) = value {
                lines.push(format!("- `{parameter}`: `{value}`"));
            }
        };
        push("provider", &self.provider);
        push("model", &self.model);
        push("thinking_level", &self.thinking);
        push("permission_mode", &self.mode);
        let crosses = machines.is_some_and(SkillMachines::crosses);
        match (machines, self.machine.as_deref()) {
            (Some(machines), _) => lines.push(machines.configuration_line()),
            (None, Some(id)) => lines.push(format!("- `node`: `{id}`")),
            (None, None) => {}
        }
        // On another machine the placement is always spelled out: the
        // skill's own default may be this conversation's worktree.
        let worktree = match self.worktree {
            None if crosses => self.machine_default,
            worktree => worktree.map(|worktree| worktree.on(crosses)),
        };
        if let Some(worktree) = worktree {
            lines.push(format!("- `branch`: {}", worktree.spawn_branch()));
        }
        if lines.is_empty() {
            return None;
        }
        Some(format!(
            "## Session configuration chosen by the user\n\n\
             The user configured the sessions this workflow spawns. Pass these values to \
             every `project_spawn_session` call; they override any default or \
             recommendation above, and you must not second-guess them:\n\n{}\n\n\
             Choose every other parameter as described above.",
            lines.join("\n")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::{SkillConfig, SkillMembers, SkillParameters, SkillWorktree};

    #[test]
    fn a_saved_configuration_accepts_exactly_the_worktrees_a_flag_names() {
        use crate::domain::settings_store::registry::virtual_skill_config::WORKTREES;
        let named = [
            SkillWorktree::Same,
            SkillWorktree::New,
            SkillWorktree::Project,
            SkillWorktree::Pushed,
        ]
        .map(SkillWorktree::flag_value);
        assert_eq!(named, WORKTREES);
    }

    const ALL: SkillParameters = SkillParameters {
        agent: true,
        worktrees: &[
            SkillWorktree::Same,
            SkillWorktree::New,
            SkillWorktree::Project,
        ],
        machine_worktrees: &[
            SkillWorktree::Pushed,
            SkillWorktree::New,
            SkillWorktree::Project,
        ],
        members: None,
    };

    #[test]
    fn parse_consumes_leading_flags_and_keeps_the_arguments() {
        let (config, rest) = SkillConfig::parse(
            " --provider=codex --model=gpt-5 --thinking=high --mode=plan --worktree=new branch",
            &ALL,
        );
        assert_eq!(rest, "branch");
        assert_eq!(
            config,
            SkillConfig {
                provider: Some("codex".into()),
                model: Some("gpt-5".into()),
                thinking: Some("high".into()),
                mode: Some("plan".into()),
                worktree: Some(SkillWorktree::New),
                machine: None,
                machine_default: Some(SkillWorktree::Pushed),
                members: Vec::new(),
                rounds: None,
            }
        );
    }

    #[test]
    fn parse_stops_at_the_first_unknown_or_disallowed_token() {
        let (config, rest) = SkillConfig::parse("--model=opus fix the --model=x flag", &ALL);
        assert_eq!(config.model.as_deref(), Some("opus"));
        assert_eq!(rest, "fix the --model=x flag");

        // A skill without agent parameters leaves agent flags in the arguments.
        let worktree_only = SkillParameters {
            agent: false,
            worktrees: &[SkillWorktree::Same, SkillWorktree::New],
            ..SkillParameters::NONE
        };
        let (config, rest) = SkillConfig::parse("--model=opus x", &worktree_only);
        assert_eq!(config, SkillConfig::default());
        assert_eq!(rest, "--model=opus x");

        // A worktree the skill doesn't offer is not consumed, nor a machine.
        for args in [
            "--worktree=project x",
            "--machine=abc x",
            "--worktree=pushed x",
        ] {
            let (_, rest) = SkillConfig::parse(args, &worktree_only);
            assert_eq!(rest, args);
        }

        for args in ["--model x", "--model= x", "--verbose=1 x"] {
            let (config, rest) = SkillConfig::parse(args, &ALL);
            assert_eq!(config.render(None), None, "{args}");
            assert_eq!(rest, args, "{args}");
        }
    }

    #[test]
    fn parse_refuses_values_that_are_not_ids() {
        // A backtick or quote would break out of the rendered code span.
        for args in ["--model=a`b x", "--model=\"opus\" x", "--mode=plan*now x"] {
            let (config, rest) = SkillConfig::parse(args, &ALL);
            assert_eq!(config.render(None), None, "{args}");
            assert_eq!(rest, args, "{args}");
        }
        let (config, _) = SkillConfig::parse("--model=opus[1m] --provider=open_code", &ALL);
        assert_eq!(config.model.as_deref(), Some("opus[1m]"));
        let (config, _) = SkillConfig::parse("--model=anthropic/claude-x@2025", &ALL);
        assert_eq!(config.model.as_deref(), Some("anthropic/claude-x@2025"));
    }

    #[test]
    fn parse_keeps_the_last_repeated_flag() {
        let (config, rest) = SkillConfig::parse("--model=a --model=b", &ALL);
        assert_eq!(config.model.as_deref(), Some("b"));
        assert_eq!(rest, "");
    }

    #[test]
    fn members_accumulate_only_for_a_skill_that_takes_several() {
        let council = SkillParameters {
            worktrees: &[SkillWorktree::Same, SkillWorktree::Project],
            members: Some(SkillMembers {
                min: 2,
                rounds: 2,
                read_only: true,
            }),
            ..SkillParameters::NONE
        };
        let args = "--member=claude_code,haiku,low --worktree=project --member=codex_cli,gpt-6-luna Which one?";
        let (config, rest) = SkillConfig::parse(args, &council);
        assert_eq!(rest, "Which one?");
        assert_eq!(config.members.len(), 2);
        assert!(config.render(None).unwrap().contains("\"mode\": \"none\""));
        let section = config.render_members(&council).unwrap();
        assert!(section.contains("**A**") && section.contains("**B**"));
        assert!(section.contains("**Rounds to run: 2**"));
        let (config, rest) = SkillConfig::parse("--rounds=4 Which one?", &council);
        assert_eq!(rest, "Which one?");
        let section = config.render_members(&council).unwrap();
        assert!(section.starts_with("## Rounds") && section.contains("**Rounds to run: 4**"));
        for refused in ["--rounds=0 x", "--rounds=+2 x"] {
            assert_eq!(SkillConfig::parse(refused, &council).1, refused);
        }
        assert_eq!(SkillConfig::parse("--rounds=3 x", &ALL).1, "--rounds=3 x");

        // Neither the other way round, nor with a malformed member.
        assert_eq!(SkillConfig::parse(args, &ALL).1, args);
        assert_eq!(
            SkillConfig::parse("--model=opus x", &council).1,
            "--model=opus x"
        );
        assert_eq!(
            SkillConfig::parse("--member=haiku x", &council).1,
            "--member=haiku x"
        );
    }

    #[test]
    fn render_lists_only_pinned_values() {
        assert_eq!(SkillConfig::default().render(None), None);
        let (config, _) = SkillConfig::parse("--model=opus --worktree=project", &ALL);
        let section = config.render(None).unwrap();
        assert!(section.starts_with("## Session configuration chosen by the user"));
        assert!(section.contains("- `model`: `opus`"));
        assert!(section.contains("`{ \"mode\": \"none\" }`"));
        assert!(!section.contains("`provider`"));
        assert!(!section.contains("thinking_level"));
    }

    #[test]
    fn empty_parameters_mean_no_wizard() {
        assert!(SkillParameters::NONE.is_empty());
        let single = SkillParameters {
            worktrees: &[SkillWorktree::New],
            ..SkillParameters::NONE
        };
        assert!(single.is_empty());
        assert!(!ALL.is_empty());
    }

    #[test]
    fn a_machine_is_named_and_swaps_the_worktree_for_the_pushed_branch() {
        use crate::domain::agents::orchestration_skills::machines::fixtures::{
            machines, SOURCE_ID, TARGET_ID,
        };
        let args = format!("--machine={TARGET_ID} --model=opus brief");
        let (config, rest) = SkillConfig::parse(&args, &ALL);
        assert_eq!(rest, "brief");
        assert_eq!(config.machine(), Some(TARGET_ID));

        // Another machine: the default placement becomes the pushed branch.
        let section = config.render(Some(&machines(TARGET_ID))).unwrap();
        assert!(section.contains(&format!("- `node`: `{TARGET_ID}` — **Linux box**")));
        assert!(section.contains("\"mode\": \"pushed_branch\""));
        assert!(!section.contains("reuse_worktree"));

        // A hand-typed "same" means the pushed branch there; "new" stays new.
        let (same, _) = SkillConfig::parse("--worktree=same", &ALL);
        let section = same.render(Some(&machines(TARGET_ID))).unwrap();
        assert!(section.contains("pushed_branch"));
        let (new, _) = SkillConfig::parse("--worktree=new", &ALL);
        let section = new.render(Some(&machines(TARGET_ID))).unwrap();
        assert!(section.contains("\"mode\": \"new_worktree\""));

        // This machine: no node, and a pushed branch is this worktree again.
        let (pushed, _) = SkillConfig::parse("--worktree=pushed", &ALL);
        let section = pushed.render(Some(&machines(SOURCE_ID))).unwrap();
        assert!(section.contains("omit `node`"));
        assert!(section.contains("reuse_worktree"));
    }
}
