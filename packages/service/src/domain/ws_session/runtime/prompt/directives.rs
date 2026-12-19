//! What a prompt names that the provider-bound expansion needs resolved
//! first: `@@` conversation references, and the machine a virtual skill's
//! `--machine` flag targets. An unknown machine fails the prompt with the
//! list of known ones, as an unresolvable reference does.

use sqlx::SqlitePool;

use super::conversation_references::{self, ResolvedConversationReference};
use crate::domain::agents::orchestration_skills::{requested_machine, MachineRef, SkillMachines};
use crate::domain::mesh::directory;

#[derive(Debug, Default)]
pub(in crate::domain::ws_session) struct PromptDirectives {
    pub references: Vec<ResolvedConversationReference>,
    pub machines: Option<SkillMachines>,
}

pub(in crate::domain::ws_session) async fn resolve(
    pool: &SqlitePool,
    feature_id: i64,
    session_id: i64,
    text: &str,
    require_workspace_mcp: bool,
) -> Result<PromptDirectives, String> {
    let references =
        conversation_references::resolve(pool, feature_id, text, require_workspace_mcp).await?;
    let machines = match requested_machine(text) {
        Some(id) => Some(skill_machines(pool, session_id, &id).await?),
        None => None,
    };
    Ok(PromptDirectives {
        references,
        machines,
    })
}

async fn skill_machines(
    pool: &SqlitePool,
    session_id: i64,
    target_id: &str,
) -> Result<SkillMachines, String> {
    let machines = directory::known_machines(pool)
        .await
        .map_err(|error| error.to_string())?;
    let target = directory::find(&machines, target_id).map_err(|error| error.to_string())?;
    let source = machines
        .iter()
        .find(|machine| machine.is_self)
        .ok_or_else(|| "This machine's mesh identity is not recorded yet".to_string())?;
    let session_uuid = crate::shared::cross_machine_id::session_uuid(pool, session_id)
        .await
        .map_err(|error| format!("Failed to read this session's id: {error}"))?;
    let named = |machine: &directory::KnownMachine| MachineRef {
        id: machine.id.clone(),
        name: machine.name.clone(),
    };
    Ok(SkillMachines {
        source: named(source),
        target: named(target),
        session_uuid,
    })
}
