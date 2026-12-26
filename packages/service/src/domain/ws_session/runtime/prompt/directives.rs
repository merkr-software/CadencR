//! What a prompt names that the provider-bound expansion needs resolved
//! first: `@@` conversation references, and the machine a virtual skill's
//! `--machine` flag targets. An unknown machine fails the prompt with the
//! list of known ones, as an unresolvable reference does.

use super::conversation_references::{self, ResolvedConversationReference};
use crate::domain::agents::orchestration_skills::{requested_machine, SkillMachines};
use crate::domain::conversations::state::ConversationsContext;

#[derive(Debug, Default)]
pub(in crate::domain::ws_session) struct PromptDirectives {
    pub references: Vec<ResolvedConversationReference>,
    pub machines: Option<SkillMachines>,
}

pub(in crate::domain::ws_session) async fn resolve(
    state: &ConversationsContext,
    feature_id: i64,
    session_id: i64,
    text: &str,
    require_workspace_mcp: bool,
) -> Result<PromptDirectives, String> {
    let references =
        conversation_references::resolve(&state.read_pool, feature_id, text, require_workspace_mcp)
            .await?;
    let machines = match requested_machine(text) {
        Some(id) => Some(
            state
                .host
                .skill_machines(session_id, &id)
                .await
                .map_err(|error| error.to_string())?,
        ),
        None => None,
    };
    Ok(PromptDirectives {
        references,
        machines,
    })
}
