//! A launch delivered while its first prompt was still starting there
//! (`dispatch_pending`): the machine stores the prompt's final outcome under
//! the launch's key, and the queue asks for it on its passes until it is
//! known. A prompt that did not start puts its warning on the launch and on
//! its schedule's last run, as one known at delivery would have.

use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use chrono::{DateTime, Utc};

use super::attempt::{prompt_not_started, PeerSide};
use super::deliver::LivePeer;
use super::model::{Delivery, LaunchError, LaunchState};
use super::{notify, retry, schedule_link, store};
use crate::app_state::AppState;
use crate::error::AppError;

/// After this the prompt's outcome is no longer asked for.
const GIVE_UP_AFTER_MINUTES: i64 = 60;

/// A check still running: the next pass does not start another.
static CHECKING: AtomicBool = AtomicBool::new(false);

/// [`check_pending`] on its own task, so a slow machine (each question can
/// wait 30 s) never holds the queue's passes; skipped while one runs.
pub(super) fn check_in_background(state: &AppState, online: HashSet<String>) {
    if CHECKING.swap(true, Ordering::AcqRel) {
        return;
    }
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            CHECKING.store(false, Ordering::Release);
        }
    }
    let state = state.clone();
    tokio::spawn(async move {
        let _done = Done;
        if let Err(error) = check_pending(&state, &online).await {
            tracing::warn!(%error, "could not check first prompts still starting");
        }
    });
}

/// Ask the machines online now about their pending first prompts.
async fn check_pending(state: &AppState, online: &HashSet<String>) -> Result<(), AppError> {
    let mut failed = Vec::new();
    for (uuid, target, since) in store::outcome_pending(&state.read_pool).await? {
        if !online.contains(&target) {
            continue;
        }
        if let Err(error) = check_through(state, &uuid, &since, &LivePeer(state)).await {
            failed.push(format!("{uuid}: {error}"));
        }
    }
    match failed.is_empty() {
        true => Ok(()),
        false => Err(AppError::internal(format!(
            "could not record first prompt outcomes ({})",
            failed.join("; ")
        ))),
    }
}

pub(crate) async fn check_through(
    state: &AppState,
    uuid: &str,
    pending_since: &str,
    peer: &impl PeerSide,
) -> Result<(), AppError> {
    let Some(row) = store::get(&state.read_pool, uuid).await? else {
        return Ok(());
    };
    let gave_up = given_up(pending_since, Utc::now());
    let warning = match peer.lookup(&row).await {
        Ok(answer) if !answer.dispatch_pending => {
            answer.dispatch_error.as_deref().map(prompt_not_started)
        }
        Ok(_) if !gave_up => return ask_again(state, uuid).await,
        Err(error) if retry::is_transient(error.code(), error.public_details()) && !gave_up => {
            return ask_again(state, uuid).await
        }
        Ok(_) | Err(_) => Some(unconfirmed()),
    };
    if !store::outcome_known(&state.write_pool, uuid, Ok(warning.as_ref())).await? {
        return Ok(());
    }
    notify(state, uuid, LaunchState::Delivered);
    if warning.is_some() {
        let delivery = Delivery::Delivered {
            conversation_uuid: row.delivered_conversation_uuid.clone(),
            warning,
        };
        schedule_link::launch_settled(state, &row, &delivery).await?;
    }
    Ok(())
}

async fn ask_again(state: &AppState, uuid: &str) -> Result<(), AppError> {
    store::outcome_known(&state.write_pool, uuid, Err(&retry::retry_at(2))).await?;
    Ok(())
}

fn given_up(pending_since: &str, now: DateTime<Utc>) -> bool {
    DateTime::parse_from_rfc3339(pending_since).map_or(true, |since| {
        now.signed_duration_since(since) > chrono::Duration::minutes(GIVE_UP_AFTER_MINUTES)
    })
}

fn unconfirmed() -> LaunchError {
    LaunchError {
        code: "MESH_LAUNCH_PROMPT_UNCONFIRMED".into(),
        message: "The conversation exists there, but whether its first prompt started could \
                  not be confirmed"
            .into(),
        details: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_outcome_is_asked_for_an_hour() {
        let now = DateTime::parse_from_rfc3339("2026-12-12T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        assert!(!given_up("2026-12-12T11:30:00Z", now));
        assert!(given_up("2026-12-12T10:59:00Z", now));
        assert!(given_up("not a time", now));
    }

    /// S21: a scheduled run whose first prompt fails after its delivery
    /// was recorded shows the failure on the schedule's last run.
    #[tokio::test]
    async fn a_late_prompt_failure_reaches_the_schedule_last_run() {
        use super::super::deliver::deliver_through;
        use super::super::test_support::{launch, mesh, queued, FakePeer, Next, ONLINE};
        use crate::domain::schedules::repository::test_support::daily_new_conversation;
        use crate::domain::schedules::repository::{get, insert};

        let (state, project) = mesh().await;
        let schedule = insert(&state.write_pool, daily_new_conversation(project, "09:00"))
            .await
            .unwrap();
        let mut item = launch(ONLINE, project);
        item.schedule_id = Some(schedule.id);
        queued(&state, &item).await;
        sqlx::query(
            "UPDATE schedules SET last_status = 'sent', last_run_at = datetime('now'),
                last_queue_uuid = ?, last_node_id = ? WHERE id = ?",
        )
        .bind(&item.uuid)
        .bind(ONLINE)
        .bind(schedule.id)
        .execute(&state.write_pool)
        .await
        .unwrap();
        let peer = FakePeer::new(vec![Next::Pending]);
        deliver_through(&state, &item.uuid, &peer).await.unwrap();
        let ran = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        assert!(ran.last_run.unwrap().error.is_none());

        peer.outcomes
            .lock()
            .unwrap()
            .insert(item.uuid.clone(), Some("the agent could not start".into()));
        let pending = store::outcome_pending(&state.read_pool).await.unwrap();
        check_through(&state, &item.uuid, &pending[0].2, &peer)
            .await
            .unwrap();
        let ran = get(&state.read_pool, schedule.id).await.unwrap().unwrap();
        let error = ran.last_run.unwrap().error.unwrap();
        assert!(error.contains("the agent could not start"), "{error}");
    }
}
