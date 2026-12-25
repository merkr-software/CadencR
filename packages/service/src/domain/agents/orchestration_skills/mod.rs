//! Provider-neutral catalog of the `/cadencr:*` **virtual** skills: the
//! orchestration workflows plus `visualize` (charts and HTML visuals the chat
//! renders inline) and `ui` (interactive widgets whose answer comes back).
//!
//! These are *not* installed into any provider (no files written into user
//! repos): they only exist inside Cadencr. Cadencr advertises them in the
//! composer's slash menu, and when one is invoked it expands the skill's prompt
//! body into the outgoing message before it reaches the agent. This keeps them
//! from leaking into a repo where they'd be broken — the skills only work while
//! Cadencr's project/workspace MCP tools are attached.
//!
//! This module is the single source of truth (name, description, prompt body);
//! it never branches on provider identity.

use std::borrow::Cow;

pub mod auto_machine;
mod config;
mod machines;
mod members;
pub mod routes;

pub(crate) use crate::domain::settings_store::registry::virtual_skill_config::is_valid_flag_value;
use config::SkillConfig;
pub use config::{SkillParameters, SkillWorktree};
pub use machines::{MachineRef, SkillMachines};
pub use members::SkillMembers;

/// Prefix that namespaces every virtual skill, e.g. `cadencr:review`.
pub const ORCHESTRATION_SKILL_PREFIX: &str = "cadencr:";

/// Placeholder a prompt body uses for the invoking CadencR session's id, so a
/// brief can name its author without the agent having to look it up.
const SESSION_ID_PLACEHOLDER: &str = "$SESSION_ID";
/// Placeholder a prompt body uses for the text typed after the command.
const ARGUMENTS_PLACEHOLDER: &str = "$ARGUMENTS";

/// Shared boundary prepended to every expanded workflow.
const PORTABLE_WORKFLOW_BOUNDARY: &str = include_str!("prompts/workflow_boundary.md");
/// Additional boundary for workflows that can receive a pushed child completion.
const CHILD_COMPLETION_BOUNDARY: &str = include_str!("prompts/child_completion_boundary.md");

/// Shared text expanded ahead of a skill's own body.
enum Preamble {
    /// An orchestration workflow driven by the CadencR MCP tools.
    Workflow,
    /// A workflow that can also receive a pushed child final message.
    FollowedWorkflow,
    /// Self-contained guidance that needs no MCP tools.
    SelfContained,
}

/// One virtual skill, surfaced as `/cadencr:<name>`.
pub struct OrchestrationSkill {
    /// Bare skill name; the surfaced command is `cadencr:<name>`.
    pub name: &'static str,
    /// One-line description used as the menu hint.
    pub description: &'static str,
    /// Full description the composer's skill wizard shows before it runs.
    pub details: &'static str,
    /// What the free-form text after the command means, if anything.
    pub argument_hint: Option<&'static str>,
    /// What the user can pin before it runs (`config::SkillConfig` flags).
    pub parameters: SkillParameters,
    /// Prompt body expanded into the outgoing message when the skill runs.
    pub body: &'static str,
    preamble: Preamble,
}

impl OrchestrationSkill {
    /// The namespaced command token, e.g. `cadencr:review`.
    pub fn command(&self) -> String {
        format!("{ORCHESTRATION_SKILL_PREFIX}{}", self.name)
    }

    /// Expand this skill into the prompt text sent to the agent. Any trailing
    /// argument string the user typed after the command replaces the
    /// `$ARGUMENTS` placeholder the prompt bodies reference (the standard
    /// slash-command convention); with no arguments the placeholder collapses
    /// to empty. `$SESSION_ID` becomes the invoking session's id. Leading
    /// configuration flags are consumed first and rendered as a section after
    /// the body; a target on another machine adds the rules that make the
    /// work travel.
    fn expand(&self, args: &str, session_id: i64, machines: Option<&SkillMachines>) -> String {
        let (config, args) = SkillConfig::parse(args, &self.parameters);
        // The id goes in before the arguments, which stay the user's verbatim text.
        let body = self
            .body
            .replace(SESSION_ID_PLACEHOLDER, &session_id.to_string())
            .replace(ARGUMENTS_PLACEHOLDER, args.trim());
        let sections = [
            config.render(machines),
            config.render_members(&self.parameters),
            machines.and_then(SkillMachines::cross_machine_section),
        ];
        let body = sections
            .into_iter()
            .flatten()
            .fold(body, |body, section| format!("{body}\n\n{section}"));
        match self.preamble {
            Preamble::FollowedWorkflow => {
                format!("{PORTABLE_WORKFLOW_BOUNDARY}\n\n{CHILD_COMPLETION_BOUNDARY}\n\n{body}")
            }
            Preamble::Workflow => format!("{PORTABLE_WORKFLOW_BOUNDARY}\n\n{body}"),
            Preamble::SelfContained => body,
        }
    }
}

/// If `text` starts with a virtual skill invocation — `/cadencr:<name>`,
/// `$cadencr:<name>`, or a bare `cadencr:<name>` — expand it into that skill's
/// full prompt body (substituting any trailing arguments for `$ARGUMENTS` and
/// `session_id`, the CadencR session the prompt is sent to, for `$SESSION_ID`).
/// Otherwise return the text unchanged.
///
/// Deliberately strict: it only matches the explicit `cadencr:` namespace on the
/// FIRST token, so it can never hijack a normal message like "review this diff".
/// `machines` is what [`requested_machine`] named, resolved by the caller.
pub fn expand_prompt<'a>(
    text: &'a str,
    session_id: i64,
    machines: Option<&SkillMachines>,
) -> Cow<'a, str> {
    match invocation(text) {
        Some((skill, rest)) => Cow::Owned(skill.expand(rest, session_id, machines)),
        None => Cow::Borrowed(text),
    }
}

/// The machine id a skill invocation's `--machine` flag names, for the
/// caller to resolve before [`expand_prompt`].
pub fn requested_machine(text: &str) -> Option<String> {
    let (skill, rest) = invocation(text)?;
    SkillConfig::parse(rest, &skill.parameters)
        .0
        .machine()
        .map(str::to_string)
}

/// What a person asked a virtual skill for: the text after the invocation and
/// its `--key=value` flags, or `text` itself when it invokes no skill.
pub fn skill_arguments(text: &str) -> &str {
    match invocation(text) {
        Some((skill, rest)) => SkillConfig::parse(rest, &skill.parameters).1,
        None => text,
    }
}

/// The catalog name of the skill `text` invokes, if any.
pub fn invoked_skill(text: &str) -> Option<&'static str> {
    invocation(text).map(|(skill, _)| skill.name)
}

fn invocation(text: &str) -> Option<(&'static OrchestrationSkill, &str)> {
    let trimmed = text.trim_start();
    let token_end = trimmed.find(char::is_whitespace).unwrap_or(trimmed.len());
    let (token, rest) = trimmed.split_at(token_end);
    let bare = token
        .strip_prefix('/')
        .or_else(|| token.strip_prefix('$'))
        .unwrap_or(token);
    let name = bare.strip_prefix(ORCHESTRATION_SKILL_PREFIX)?;
    let skill = ORCHESTRATION_SKILLS
        .iter()
        .find(|skill| skill.name == name)?;
    Some((skill, rest))
}

/// The complete, declarative catalog. Add a skill by adding an entry and its
/// prompt file under `prompts/` — nothing provider-specific belongs here.
pub const ORCHESTRATION_SKILLS: &[OrchestrationSkill] = &[
    OrchestrationSkill {
        name: "review",
        description: "Spawn an independent reviewer session on this worktree",
        details: "Starts a separate, read-only reviewer session that reads the diff itself and \
                  reports prioritized findings (severity, file:line, problem, fix). Its report \
                  comes back into this conversation, and nothing is changed until you decide \
                  what to do with it. A different model than this one gives the most \
                  independent review.",
        argument_hint: Some("unstaged (default) or branch"),
        parameters: SPAWN_PARAMETERS,
        body: include_str!("prompts/review.md"),
        preamble: Preamble::FollowedWorkflow,
    },
    OrchestrationSkill {
        name: "rescue",
        description: "Hand this stuck conversation to a fresh model for an unblock suggestion",
        details: "Summarizes where this conversation is stuck and hands that summary to a fresh \
                  session, ideally on another provider or model. It diagnoses the blocker and \
                  proposes one concrete next step plus an alternative, which come back here for \
                  you to accept or redirect.",
        argument_hint: Some("Optional hint about where to focus"),
        parameters: SPAWN_PARAMETERS,
        body: include_str!("prompts/rescue.md"),
        preamble: Preamble::FollowedWorkflow,
    },
    OrchestrationSkill {
        name: "status",
        description: "Render the live tree of spawned Cadencr sessions and any blocked gates",
        details: "Reads the session graph and renders the sessions related to this one with \
                  their live status, flagging any that wait on a gate. Strictly read-only.",
        argument_hint: Some("Optional session id or title to focus on"),
        parameters: SkillParameters::NONE,
        body: include_str!("prompts/status.md"),
        preamble: Preamble::Workflow,
    },
    OrchestrationSkill {
        name: "parallelize",
        description: "Fan out independent sub-tasks into isolated Cadencr worktrees",
        details: "Splits the work into independent sub-tasks and spawns one session per \
                  sub-task, each in its own new worktree so their edits cannot collide. It \
                  tracks which ones have replied and asks what to do with the results once \
                  all are back. The configuration below applies to every spawned session.",
        argument_hint: Some("The independent sub-tasks, e.g. backend tests; frontend tests"),
        parameters: SkillParameters {
            agent: true,
            worktrees: &[SkillWorktree::New],
            machine_worktrees: &[SkillWorktree::New],
            members: None,
        },
        body: include_str!("prompts/parallelize.md"),
        preamble: Preamble::FollowedWorkflow,
    },
    OrchestrationSkill {
        name: "orchestrate",
        description: "Build a task end to end with parallel workers, then merge and test it",
        details: "Splits the task into work items and spawns one worker session per item, each \
                  in its own new worktree, where it commits its work. As each worker finishes, \
                  CadencR merges its branch into the base branch (a worker fixes its own \
                  conflicts); once all are in, this conversation runs the tests and writes what \
                  the task asks for. Nothing waits for you. The configuration below applies to \
                  every worker.",
        argument_hint: Some("The task to build, e.g. add rate limiting; fix the timezone bug"),
        // CadencR merges each worker's branch here: workers stay on this machine.
        parameters: SkillParameters {
            agent: true,
            worktrees: &[SkillWorktree::New],
            machine_worktrees: &[],
            members: None,
        },
        body: include_str!("prompts/orchestrate.md"),
        preamble: Preamble::FollowedWorkflow,
    },
    OrchestrationSkill {
        name: "council",
        description: "Put a hard question to several models that answer, then criticize each other",
        details: "Asks the same question to each member in a session of its own: they answer \
                  without seeing each other, then each criticizes the other answers, given \
                  without model names, and may change its mind. This conversation then reports \
                  the agreements, the disagreements that remain, what criticism changed and a \
                  recommendation. Members all work in this conversation's folder, where they \
                  read the code and are asked to change nothing.",
        argument_hint: Some("The question, e.g. SQLite or Postgres for the job queue?"),
        // No placement to choose: everyone reads the same files as this conversation.
        parameters: SkillParameters {
            members: Some(SkillMembers {
                min: 2,
                rounds: 2,
                read_only: true,
            }),
            ..SkillParameters::NONE
        },
        body: include_str!("prompts/council.md"),
        // Its report draws on the replies, which the completion boundary forbids.
        preamble: Preamble::Workflow,
    },
    OrchestrationSkill {
        name: "race",
        description: "Have several models build the same task, then challenge each other's code",
        details: "Gives the same task to each member, in a new worktree of its own: they build \
                  it without seeing each other, then each reviews the other solutions, given \
                  without model names, and improves its own. This conversation then runs the \
                  same checks on every solution, compares them and recommends one. Nothing is \
                  merged until you pick a winner.",
        argument_hint: Some("The task, e.g. add rate limiting to the public API"),
        parameters: SkillParameters {
            worktrees: &[SkillWorktree::New],
            members: Some(SkillMembers {
                min: 2,
                rounds: 2,
                read_only: false,
            }),
            ..SkillParameters::NONE
        },
        body: include_str!("prompts/race.md"),
        // Like the council, it compares the replies.
        preamble: Preamble::Workflow,
    },
    OrchestrationSkill {
        name: "handoff",
        description: "Transfer this work to a successor session with a self-contained brief",
        details: "Writes a self-contained brief (goal, git state, decisions, commands run, what \
                  is verified, next steps) and hands the work to a successor session, recorded \
                  as a handoff in the session graph. The successor first checks the git state \
                  against the brief and reads this conversation when something is unclear. Keep \
                  the same worktree to continue on the exact same changes, uncommitted ones \
                  included, or ask to commit first.",
        argument_hint: Some("Who to hand off to, or why (e.g. commit first)"),
        parameters: SkillParameters { ..SPAWN_PARAMETERS },
        body: include_str!("prompts/handoff.md"),
        preamble: Preamble::FollowedWorkflow,
    },
    OrchestrationSkill {
        name: "visualize",
        description: "Draw a chart, diagram, dashboard or progress report inline",
        details: "Draws a chart, architecture diagram, metrics dashboard or progress report \
                  from real data, rendered inline in this conversation.",
        argument_hint: Some("What to visualize"),
        parameters: SkillParameters::NONE,
        body: concat!(
            include_str!("prompts/visualize.md"),
            "\n",
            include_str!("prompts/visualize_kit.md")
        ),
        preamble: Preamble::SelfContained,
    },
    OrchestrationSkill {
        name: "ui",
        description: "Ask with an interactive form, decision picker or triage checklist",
        details: "Builds a native interactive widget inline in this conversation (a form, a \
                  decision between options, a triage checklist, a sortable table) and waits for \
                  your answer, which comes back to the agent as your next message.",
        argument_hint: Some("<what to ask the user>"),
        parameters: SkillParameters::NONE,
        body: concat!(
            include_str!("prompts/ui.md"),
            "\n",
            include_str!("prompts/ui_catalog.md")
        ),
        preamble: Preamble::SelfContained,
    },
];

/// The `cadencr-ui` component catalog and format, generated from the
/// desktop's catalog (`pnpm --filter @cadencr/desktop generate:ui-catalog`).
/// Also served whole by the `project_get_ui_catalog` MCP tool.
pub const UI_CATALOG: &str = include_str!("prompts/ui_catalog.md");

/// Parameters of a skill that spawns one helper session next to this one,
/// here or on another machine, and waits for its reply.
const SPAWN_PARAMETERS: SkillParameters = SkillParameters {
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

#[cfg(test)]
mod tests {
    use super::{expand_prompt, ORCHESTRATION_SKILLS, PORTABLE_WORKFLOW_BOUNDARY};

    /// The session a test invocation is sent to.
    const SESSION: i64 = 4242;

    fn skill_body(name: &str) -> &'static str {
        ORCHESTRATION_SKILLS
            .iter()
            .find(|skill| skill.name == name)
            .unwrap()
            .body
    }

    #[test]
    fn expand_prompt_expands_namespaced_invocation_across_prefixes() {
        // With no arguments the `$ARGUMENTS` placeholder collapses to empty.
        let expected = format!(
            "{PORTABLE_WORKFLOW_BOUNDARY}\n\n{}",
            skill_body("status").replace("$ARGUMENTS", "")
        );
        for token in ["cadencr:status", "/cadencr:status", "$cadencr:status"] {
            let expanded = expand_prompt(token, SESSION, None);
            assert_eq!(expanded, expected, "prefix {token}");
            assert!(expanded.starts_with("## CadencR workflow boundary"));
            assert!(expanded.contains("This virtual skill is self-contained"));
            assert!(expanded.contains("Do not search the filesystem for CadencR's installation"));
            assert!(expanded.contains("Inter-agent messages steer an active target turn"));
            assert!(expanded.contains("Do **not** poll"));
            assert!(!expanded.contains("## Child completion ownership"));
        }
    }

    #[test]
    fn expand_prompt_substitutes_trailing_arguments() {
        for (name, arguments) in [
            ("review", "branch"),
            ("parallelize", "backend tests; frontend tests"),
            ("orchestrate", "W1. Rate limiting\nW2. Timezone drift"),
            ("handoff", "continue with a different model"),
        ] {
            let invocation = format!("/cadencr:{name} {arguments}");
            let expanded = expand_prompt(&invocation, SESSION, None);
            assert!(expanded.contains(arguments), "skill {name}");
            assert!(!expanded.contains("$ARGUMENTS"), "skill {name}");
        }
    }

    #[test]
    fn handoff_requires_spawn_before_explicit_handoff_link() {
        let expanded = expand_prompt("/cadencr:handoff use another model", SESSION, None);
        let spawn = expanded
            .find("first call `project_spawn_session`")
            .expect("spawn instruction");
        let link = expanded
            .find("call `project_link_sessions`")
            .expect("handoff link instruction");

        assert!(spawn < link);
        assert!(expanded.contains("not successful until both"));
    }

    /// The handoff brief template reaches the successor with its author's id
    /// already filled in, so the successor can read its predecessor.
    #[test]
    fn handoff_brief_names_the_predecessor_and_the_successor_first_steps() {
        let expanded = expand_prompt("/cadencr:handoff commit first", SESSION, None);
        assert!(expanded.contains("# Handoff from CadencR session 4242"));
        for section in [
            "**Goal**",
            "**State**",
            "**Decisions**",
            "**Where to look**",
            "**Verified**",
            "**Open questions**",
            "**Next steps**",
            "**How to verify**",
        ] {
            assert!(expanded.contains(section), "missing {section}");
        }
        let first_steps = expanded.find("## Your first steps").expect("first steps");
        let check_git = expanded.find("`git status --short` match **State**");
        let read = expanded.find("`project_read_session` (`session_id: 4242`");
        let report = expanded.find("Report every discrepancy you found before changing");
        assert!(Some(first_steps) < check_git);
        assert!(check_git < read && read < report);
        // Committing first is the user's call, and the brief carries the sha.
        assert!(expanded.contains("If the user asks to commit first"));
        assert!(expanded.contains("git log -1 --format='%H %s'"));
        assert!(expanded.contains("Never push."));
    }

    #[test]
    fn every_skill_names_the_invoking_session_and_never_leaks_the_placeholder() {
        for skill in ORCHESTRATION_SKILLS {
            let command = skill.command();
            let expanded = expand_prompt(&command, SESSION, None);
            assert!(!expanded.contains("$SESSION_ID"), "{}", skill.name);
        }
        let review = expand_prompt("/cadencr:review", SESSION, None);
        assert!(review.contains("`project_read_session` (`session_id: 4242`)"));
        for name in ["rescue", "parallelize"] {
            let invocation = format!("/cadencr:{name}");
            let expanded = expand_prompt(&invocation, SESSION, None);
            assert!(expanded.contains("session `4242`, readable with"), "{name}");
        }
        // Whoever answers the child's gates lets it read the parent.
        assert!(review.contains("Allow a child's"));
    }

    #[test]
    fn a_reviewer_writes_nothing_and_reviews_a_pinned_range() {
        let review = expand_prompt("/cadencr:review branch", SESSION, None);
        // Not even ignored files: builds, caches and test databases are writes.
        assert!(review.contains("even into ignored files"));
        assert!(review.contains("no build, test run, cache, generated file or database"));
        assert!(review.contains("the user's own write limits"));
        assert!(review.contains("git diff <base-sha> <head-sha>"));
        assert!(review.contains("git show <head-sha>:<path>"));
        assert!(!review.contains("change no tracked file"));
    }

    #[test]
    fn session_id_never_rewrites_the_user_arguments() {
        let expanded = expand_prompt("/cadencr:handoff keep $SESSION_ID literal", SESSION, None);
        assert!(expanded.contains("`keep $SESSION_ID literal`"));
        // A message that invokes no skill is never touched.
        assert_eq!(
            expand_prompt("echo $SESSION_ID", SESSION, None),
            "echo $SESSION_ID"
        );
    }

    #[test]
    fn followed_skills_get_the_shared_child_completion_boundary() {
        for name in ["review", "rescue", "parallelize", "orchestrate", "handoff"] {
            let invocation = format!("/cadencr:{name}");
            let expanded = expand_prompt(&invocation, SESSION, None);
            assert!(expanded.contains("## Child completion ownership"));
            assert!(
                expanded.contains("visible to the user in this conversation"),
                "{name} must recognize that the child reply is already visible"
            );
            assert!(expanded.contains(
                "Do not repeat, paraphrase, reformat, summarize, or quote the child's final"
            ));
        }

        let review = expand_prompt("/cadencr:review", SESSION, None);
        assert!(review.contains("ask the user what they want to do"));
        assert!(review.contains("with the review"));
    }

    #[test]
    fn workflow_skills_recommend_cadencr_ui_and_visuals() {
        for name in [
            "review",
            "rescue",
            "parallelize",
            "handoff",
            "status",
            "orchestrate",
        ] {
            let invocation = format!("/cadencr:{name}");
            let expanded = expand_prompt(&invocation, SESSION, None);
            assert!(
                expanded.contains("```cadencr-ui"),
                "{name} must recommend cadencr-ui"
            );
            assert!(
                expanded.contains("project_get_ui_catalog"),
                "{name} must reference project_get_ui_catalog"
            );
            assert!(
                expanded.contains("```mermaid") && expanded.contains("```vega-lite"),
                "{name} must allow charts/diagrams when helpful"
            );
        }

        assert!(expand_prompt("/cadencr:review", SESSION, None).contains("ChecklistItem"));
        assert!(expand_prompt("/cadencr:rescue", SESSION, None).contains("OptionCard"));
        assert!(expand_prompt("/cadencr:parallelize", SESSION, None).contains("Checkbox"));
        assert!(expand_prompt("/cadencr:handoff", SESSION, None).contains("OptionCard"));
        assert!(expand_prompt("/cadencr:status", SESSION, None).contains("no `submit` action"));
        assert!(expand_prompt("/cadencr:orchestrate", SESSION, None).contains("no `submit` action"));
    }

    /// The trigger line goes alone on the first line and the task follows it
    /// verbatim, multi-line: CadencR merges the workers, the lead tests and reports.
    #[test]
    fn orchestrate_expands_the_task_after_a_lead_workflow_that_merges() {
        let task = "You are working in the Ledger repository.\n\nW1. Rate limiting. Module: src/rate-limiter.ts\n- It is a token bucket per key.";
        let invocation = format!("/cadencr:orchestrate\n{task}");
        let expanded = expand_prompt(&invocation, SESSION, None);
        assert!(expanded.starts_with("## CadencR workflow boundary"));
        assert!(
            expanded.trim_end().ends_with(task),
            "the task closes the prompt verbatim"
        );
        for step in [
            "project_spawn_session",
            "\"mode\": \"new_worktree\"",
            "\"merge\": true",
            "wakes you **once**",
            "git merge --no-ff",
            "run the full test suite",
        ] {
            assert!(expanded.contains(step), "missing {step}");
        }
        assert!(!expanded.contains("ask what the user wants"));
    }

    #[test]
    fn council_asks_its_members_separately_before_showing_them_each_other() {
        let expanded = expand_prompt(
            "/cadencr:council --member=claude_code,haiku --member=codex_cli,gpt-6-luna,low Rust or Go?",
            SESSION,
            None,
        );
        assert!(expanded.contains("**Question:** Rust or Go?"));
        assert!(expanded.contains("`model`: `gpt-6-luna`, `thinking_level`: `low`"));
        // Its report quotes the replies: the boundary that forbids it stays out.
        assert!(!expanded.contains("## Child completion ownership"));
        let first = expanded.find("## 2. First round: independent answers");
        let second = expanded.find("## 4. Next rounds: criticism");
        let report = expanded.find("## 5. Report");
        assert!(first.is_some() && first < second && second < report);
        for rule in [
            "`read_only`: `true`",
            "\"stop\": true",
            "\"mode\": \"reuse_worktree\"",
            "send every member the same text",
            "Leave out your opinion",
            "Remove only what gives away a model",
            "right after you denied it something is not out yet",
            "**Fewer than two answers is not a council.**",
            "Never average positions",
        ] {
            assert!(expanded.contains(rule), "missing {rule}");
        }
        // Nobody pinned: the chair picks from what is installed.
        let open = expand_prompt("/cadencr:council Rust or Go?", SESSION, None);
        assert!(!open.contains("## Members chosen by the user"));
        assert!(open.contains("project_list_agent_providers"));
        assert!(open.contains("**Rounds to run: 2**"));
    }

    #[test]
    fn race_builds_apart_then_challenges_and_merges_only_what_the_user_picks() {
        let expanded = expand_prompt(
            "/cadencr:race --member=claude_code,haiku --member=codex_cli,gpt-6-luna --rounds=3 Add a cache",
            SESSION,
            None,
        );
        assert!(expanded.contains("**Task:** Add a cache"));
        assert!(expanded.contains("**Rounds to run: 3**"));
        assert!(!expanded.contains("## Child completion ownership"));
        let build = expanded.find("## 2. First round: everyone builds");
        let challenge = expanded.find("## 4. Next rounds: challenge");
        let compare = expanded.find("## 5. Compare");
        let pick = expanded.find("## 7. After the user picks");
        assert!(build.is_some() && build < challenge && challenge < compare && compare < pick);
        // Where the prose wraps is not a rule.
        let prose = expanded.split_whitespace().collect::<Vec<_>>().join(" ");
        for rule in [
            "\"mode\": \"new_worktree\"",
            "\"stop\": true",
            "send every member the same text",
            "no model or company name",
            "right after you denied it something is not out yet",
            "Never merge, cherry-pick or delete anything before the user has picked",
            "project_merge_session",
        ] {
            assert!(prose.contains(rule), "missing {rule}");
        }
        assert!(!expanded.contains("`read_only`: `true`"));
    }

    #[test]
    fn visualize_expands_to_self_contained_guidance() {
        let expanded = expand_prompt("/cadencr:visualize weekly build times", SESSION, None);
        assert!(expanded.contains("weekly build times"));
        assert!(expanded.contains("```vega-lite"));
        assert!(expanded.contains("```cadencr-ui"));
        // An agent cannot run `/cadencr:ui`; the catalog tool is its way in.
        assert!(expanded.contains("project_get_ui_catalog"));
        assert!(expanded.contains("window.cadencr.openFile"));
        assert!(!expanded.contains("window.cadencr.submit"));
        // Points at the catalog instead of inlining it.
        assert!(!expanded.contains("## Components"));
        // No orchestration preamble: without the visual tools, the fence
        // below still draws.
        assert!(!expanded.contains("## CadencR workflow boundary"));
        assert!(!expanded.contains("$ARGUMENTS"));
    }

    /// Rich HTML visuals go through the visual tools, created once and then
    /// edited with small replacements; the old fence is the fallback.
    #[test]
    fn visualize_creates_html_visuals_once_then_edits_them() {
        let expanded = expand_prompt("/cadencr:visualize weekly build times", SESSION, None);
        for needle in [
            "Call `project_visual_create` with a short `title`",
            "Call `project_visual_edit`",
            "`base_version` (the version your last create or edit returned)",
            "smallest `old_text` / `new_text` replacements",
            "Never create it again and never paste its HTML in a reply",
            "After compaction, or when unsure of the exact HTML, read it first with `project_visual_read`",
            "one or two sentences on what it shows, without its HTML",
            "When the `project_visual_*` tools are not available, or answer that they only work inside a CadencR conversation, put the fragment in a ```cadencr-html fence",
        ] {
            assert!(expanded.contains(needle), "missing {needle}");
        }
        // The fence is only the fallback, never the way an intent is drawn.
        assert_eq!(expanded.matches("```cadencr-html").count(), 1);
    }

    #[test]
    fn visualize_carries_the_kit_reference_and_diagram_helper() {
        let expanded = expand_prompt("/cadencr:visualize feature progress", SESSION, None);
        assert!(expanded.contains("## Kit reference"));
        assert!(expanded.contains("<script src=\"cadencr:diagram\"></script>"));
        assert!(expanded.contains("cadencr.diagram(document.getElementById"));
        assert!(expanded.contains("cadencr.spark("));
        assert!(expanded.contains("data-icon="));
        assert!(expanded.contains("## Choose by intent"));
        assert!(expanded.contains("Quality checklist"));
        // The stat grid is no longer the opener agents copy: the first HTML
        // example fence opens with something else.
        let fence = "```html\n<";
        let first_html = expanded.find(fence).expect("html example fence") + fence.len() - 1;
        let opener: String = expanded[first_html..].chars().take(200).collect();
        assert!(opener.starts_with('<'), "{opener}");
        assert!(!opener.contains("class=\"grid\""), "{opener}");
        assert!(!opener.contains("stat"), "{opener}");
    }

    /// The icon names the skill lists are exactly the desktop's curated set
    /// (`VISUAL_ICON_NAMES`), whose shapes load without the rest of Lucide.
    #[test]
    fn visualize_lists_exactly_the_desktop_icon_names() {
        let source = include_str!("../../../../../desktop/src/lib/visuals/visual-icons.ts");
        let start = source.find("VISUAL_ICON_NAMES = [").expect("icon list");
        let end = start + source[start..].find("] as const").expect("icon list end");
        let desktop: Vec<&str> = source[start..end].split('"').skip(1).step_by(2).collect();
        assert!(desktop.len() > 50, "parsed {} icon names", desktop.len());
        let kit = skill_body("visualize");
        let listed = kit
            .lines()
            .find(|line| line.starts_with("git-branch "))
            .expect("icon name line");
        assert_eq!(listed.split(' ').collect::<Vec<_>>(), desktop);
    }

    #[test]
    fn ui_expands_to_self_contained_guidance_and_the_catalog() {
        let expanded = expand_prompt("/cadencr:ui which storage engine to use", SESSION, None);
        assert!(expanded.starts_with("## CadencR interactive UI"));
        assert!(expanded.contains("which storage engine to use"));
        assert!(expanded.contains("```cadencr-ui"));
        assert!(expanded.contains("stop and wait for the user's answer"));
        assert!(expanded.contains("project_ask_ui"));
        assert!(expanded.ends_with(super::UI_CATALOG));
        assert!(!expanded.contains("## CadencR workflow boundary"));
        assert!(!expanded.contains("$ARGUMENTS"));
    }

    #[test]
    fn expand_prompt_applies_the_wizard_configuration() {
        let expanded = expand_prompt(
            "/cadencr:review --provider=codex --model=gpt-5 --worktree=new branch",
            SESSION,
            None,
        );
        assert!(expanded.contains("**Scope argument:** `branch`"));
        assert!(!expanded.contains("--model="));
        let section = expanded
            .find("## Session configuration chosen by the user")
            .expect("configuration section");
        assert!(section > expanded.find("Follow these steps exactly").unwrap());
        assert!(expanded.contains("- `provider`: `codex`"));
        assert!(expanded.contains("- `model`: `gpt-5`"));
        assert!(expanded.contains("\"mode\": \"new_worktree\""));

        // Without flags nothing is appended.
        assert!(!expand_prompt("/cadencr:review", SESSION, None).contains("Session configuration"));
        // A skill without parameters keeps flag-looking text as its argument.
        let status = expand_prompt("/cadencr:status --model=opus", SESSION, None);
        assert!(status.contains("--model=opus"));
        assert!(!status.contains("Session configuration"));
    }

    #[test]
    fn spawning_skills_declare_parameters_and_details() {
        for skill in ORCHESTRATION_SKILLS {
            assert!(!skill.details.is_empty(), "{} missing details", skill.name);
            let spawns = skill.body.contains("project_spawn_session");
            let agents = skill.parameters.agent || skill.parameters.members.is_some();
            assert_eq!(agents, spawns, "{}", skill.name);
            assert_eq!(skill.parameters.is_empty(), !spawns, "{}", skill.name);
        }
    }

    #[test]
    fn expand_prompt_never_hijacks_a_plain_message() {
        // Bare words that merely resemble a skill name must pass through.
        for text in [
            "review this diff please",
            "status update for the team",
            "cadencr is great",
            "please run cadencr:status later",
            "",
        ] {
            assert_eq!(expand_prompt(text, SESSION, None), text, "text {text:?}");
        }
    }

    #[test]
    fn expand_prompt_ignores_unknown_skill_name() {
        assert_eq!(
            expand_prompt("/cadencr:nope", SESSION, None),
            "/cadencr:nope"
        );
    }

    #[test]
    fn catalog_has_expected_skills_with_bodies() {
        let names: Vec<&str> = ORCHESTRATION_SKILLS.iter().map(|s| s.name).collect();
        assert_eq!(
            names,
            vec![
                "review",
                "rescue",
                "status",
                "parallelize",
                "orchestrate",
                "council",
                "race",
                "handoff",
                "visualize",
                "ui"
            ]
        );
        for skill in ORCHESTRATION_SKILLS {
            assert!(
                !skill.description.is_empty(),
                "{} missing description",
                skill.name
            );
            assert!(
                skill.body.len() > 100,
                "{} body looks empty/stub",
                skill.name
            );
        }
    }

    #[test]
    fn catalog_names_are_unique_and_command_safe() {
        let mut seen = std::collections::HashSet::new();
        for skill in ORCHESTRATION_SKILLS {
            assert!(
                seen.insert(skill.name),
                "duplicate skill name {}",
                skill.name
            );
            assert!(
                skill
                    .name
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c == '-'),
                "{} is not a safe command/file name",
                skill.name
            );
        }
    }

    /// `--machine` naming another machine: the configuration names it, and
    /// the rules that make the work travel follow it.
    #[test]
    fn a_handoff_to_another_machine_pushes_first_and_names_the_predecessor_by_uuid() {
        use super::machines::fixtures::{machines, SESSION_UUID, SOURCE_ID, TARGET_ID};
        use super::requested_machine;
        let invocation = format!("/cadencr:handoff --machine={TARGET_ID} continue the tests");
        assert_eq!(requested_machine(&invocation).as_deref(), Some(TARGET_ID));
        let expanded = expand_prompt(&invocation, SESSION, Some(&machines(TARGET_ID)));
        assert!(expanded.contains("`continue the tests`"));
        let configuration = expanded
            .find("## Session configuration chosen by the user")
            .unwrap();
        let cross = expanded
            .find("## Cross-machine session: another machine runs it")
            .unwrap();
        assert!(configuration < cross);
        for rule in [
            "\"Never push\"\nincluded",
            "git ls-remote origin refs/heads/<branch>",
            "**stop and do not\n   spawn**",
            &format!("node: \"{TARGET_ID}\""),
            &format!("session `{SESSION_UUID}` on machine"),
            &format!("`node: \"{SOURCE_ID}\"` and `session_uuid: \"{SESSION_UUID}\"`"),
            "`setup_worktree`",
            "`git fetch origin`",
            "`project_respond_gate` (`node`, `session_uuid`",
            "target_session_uuid",
        ] {
            assert!(expanded.contains(rule), "missing {rule:?}");
        }
        assert!(expanded.contains("\"mode\": \"pushed_branch\""));

        // The same flag naming this machine adds no rule.
        let here = format!("/cadencr:handoff --machine={SOURCE_ID}");
        let expanded = expand_prompt(&here, SESSION, Some(&machines(SOURCE_ID)));
        assert!(!expanded.contains("Cross-machine session"));
        assert!(expanded.contains("omit `node`"));
    }

    #[test]
    fn workers_that_cadencr_merges_stay_on_this_machine() {
        use super::requested_machine;
        let orchestrate = "/cadencr:orchestrate --machine=abc W1. task";
        assert_eq!(requested_machine(orchestrate), None);
        assert!(expand_prompt(orchestrate, SESSION, None).contains("--machine=abc W1. task"));
        for skill in ORCHESTRATION_SKILLS {
            let offers = skill.parameters.offers_machine();
            let expected = ["review", "rescue", "parallelize", "handoff"].contains(&skill.name);
            assert_eq!(offers, expected, "{}", skill.name);
        }
    }
}
