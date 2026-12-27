//! Atomic terminal persistence and ordered setup completion events.

use sqlx::SqlitePool;

use super::setup_events::{send_error, send_ready};
use super::setup_run::{recorded_run, SetupRun};
use super::setup_state::{persist_setup_state, SetupState};
use crate::features::run_registry::FeatureRunPermit;
use crate::workflow::worktree::envelope::WsSender;

pub(super) async fn finish_error(
    write_pool: &SqlitePool,
    feature_id: i64,
    sender: &WsSender,
    permit: Option<FeatureRunPermit>,
    error: &str,
    log: &str,
    prior_persistence_error: Option<&str>,
) {
    let persistence =
        persist_setup_state(write_pool, feature_id, SetupState::Error { error, log }).await;
    let display_error = match persistence {
        Ok(()) => error.to_string(),
        Err(final_error) => match prior_persistence_error {
            Some(prior_error) => format!(
                "{error}. Setup output could not be persisted ({prior_error}); final state persistence also failed ({final_error})"
            ),
            None => format!("{error}. Final setup state could not be persisted: {final_error}"),
        },
    };
    let run = ended_run(write_pool, feature_id).await;
    let emit = || send_error(feature_id, sender, run.as_ref(), &display_error, log);
    if let Some(permit) = permit {
        permit.finish(emit);
    } else {
        emit();
    }
}

pub(super) async fn finish_ready(
    write_pool: &SqlitePool,
    feature_id: i64,
    sender: &WsSender,
    permit: FeatureRunPermit,
    log: &str,
    prior_persistence_error: Option<&str>,
) {
    if let Err(error) = persist_setup_state(write_pool, feature_id, SetupState::Ready { log }).await
    {
        finish_error(
            write_pool,
            feature_id,
            sender,
            Some(permit),
            &error,
            log,
            prior_persistence_error,
        )
        .await;
        return;
    }
    let run = ended_run(write_pool, feature_id).await;
    permit.finish(|| send_ready(feature_id, sender, run.as_ref(), log));
}

/// Ready without a run: the project has no setup commands.
pub(super) async fn finish_nothing_to_run(
    write_pool: &SqlitePool,
    feature_id: i64,
    sender: &WsSender,
    permit: FeatureRunPermit,
) {
    match persist_setup_state(write_pool, feature_id, SetupState::NothingToRun).await {
        Ok(()) => permit.finish(|| send_ready(feature_id, sender, None, "")),
        Err(error) => {
            finish_error(
                write_pool,
                feature_id,
                sender,
                Some(permit),
                &error,
                "",
                None,
            )
            .await;
        }
    }
}

/// The run as it was just closed. The outcome is saved: when it cannot be read
/// back here, its duration is only told later, with the settings.
async fn ended_run(write_pool: &SqlitePool, feature_id: i64) -> Option<SetupRun> {
    recorded_run(write_pool, feature_id)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(feature_id, %error, "worktree setup finished without its duration");
            None
        })
}
