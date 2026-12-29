//! A scheduled skill prompt saved with `--machine=auto` (the composer's
//! wizard left the machine to Auto): placement decides at each run, as it
//! does for a schedule targeting `auto`, and the flag becomes that machine
//! before the prompt goes out. No machine eligible fails the run with why.

use std::borrow::Cow;

use super::fire::{place_auto, LivePlacer, Placed};
use crate::error::AppError;
use crate::schedules::models::Schedule;
use crate::schedules::runtime;
use crate::state::SchedulesContext;
use cadencr_agents::orchestration_skills::auto_machine::{
    asks_auto_machine, requested_provider, with_machine,
};

/// `schedule` with its prompt's Auto machine resolved; borrowed when it asks
/// for none. `Err`: the run fails with this text.
pub async fn resolve<'a>(
    state: &SchedulesContext,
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
async fn choose(state: &SchedulesContext, schedule: &Schedule) -> Result<Option<String>, Choice> {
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
            runtime::select_for_project(&state.read_pool, project_id, &schedule.target)
                .await?
                .provider
        }
    };
    match place_auto(
        &state.mesh,
        &LivePlacer,
        project_id,
        &provider,
        &schedule.target,
    )
    .await?
    {
        Ok(Placed::Here(_)) => Ok(None),
        Ok(Placed::There(node_id, _)) => Ok(Some(node_id)),
        Err(no_machine) => Err(Choice::NoMachine(no_machine)),
    }
}
