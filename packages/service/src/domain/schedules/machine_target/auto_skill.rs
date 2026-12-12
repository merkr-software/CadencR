//! A scheduled skill prompt saved with `--machine=auto` (the composer's
//! wizard left the machine to Auto): placement decides at each run, as it
//! does for a schedule targeting `auto`, and the flag becomes that machine
//! before the prompt goes out. No machine eligible fails the run with why.

use std::borrow::Cow;

use super::fire::no_eligible_machine;
use crate::app_state::AppState;
use crate::domain::agents::orchestration_skills::auto_machine::{
    asks_auto_machine, requested_provider, with_machine,
};
use crate::domain::mesh::placement_query::PlacementQuery;
use crate::domain::mesh::placement_routes::place;
use crate::domain::projects::service::resolve_project_root;
use crate::domain::schedules::models::Schedule;
use crate::domain::schedules::runtime::resolve_provider;
use crate::error::AppError;

/// `schedule` with its prompt's Auto machine resolved; borrowed when it asks
/// for none. `Err`: the run fails with this text.
pub async fn resolve<'a>(
    state: &AppState,
    schedule: &'a Schedule,
) -> Result<Cow<'a, Schedule>, String> {
    if !asks_auto_machine(&schedule.prompt) {
        return Ok(Cow::Borrowed(schedule));
    }
    let machine = choose(state, schedule).await.map_err(|error| match error {
        Choice::Failed(error) => error.to_string(),
        Choice::NoMachine(text) => text,
    })?;
    let mut resolved = schedule.clone();
    resolved.prompt = with_machine(&schedule.prompt, machine.as_deref());
    Ok(Cow::Owned(resolved))
}

enum Choice {
    Failed(AppError),
    NoMachine(String),
}

impl From<AppError> for Choice {
    fn from(error: AppError) -> Self {
        Self::Failed(error)
    }
}

/// The chosen machine's id, `None` for this one.
async fn choose(state: &AppState, schedule: &Schedule) -> Result<Option<String>, Choice> {
    let project_id = match (schedule.target.project_id, schedule.context.project_id) {
        (Some(id), _) | (None, Some(id)) => id,
        (None, None) => {
            return Err(Choice::Failed(AppError::internal(format!(
                "schedule {} has no project",
                schedule.id
            ))))
        }
    };
    let provider = match requested_provider(&schedule.prompt) {
        Some(provider) => provider,
        None => {
            let path = resolve_project_root(&state.read_pool, project_id).await?;
            resolve_provider(state, project_id, &path.to_string_lossy(), &schedule.target).await?
        }
    };
    let answer = place(
        state,
        &PlacementQuery {
            project_id: Some(project_id),
            origin_identity: None,
            provider_id: provider,
            model_id: None,
            exclude_unreachable: Vec::new(),
        },
    )
    .await?;
    let Some(chosen) = &answer.chosen else {
        return Err(Choice::NoMachine(no_eligible_machine(&answer)));
    };
    let here = answer
        .ranked
        .iter()
        .any(|entry| entry.node_id == chosen.node_id && entry.is_self);
    Ok((!here).then(|| chosen.node_id.clone()))
}
