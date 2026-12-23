//! What a turn's end means for its account's limits: figures to read again,
//! and, when a spent limit ended it, a resume to offer.

use std::time::Duration;

use super::pauses::{self, StoppedTurn};
use super::QuotaAccount;
use crate::app_state::AppState;
use crate::domain::agents::providers::ProviderAdapterHandle;
use crate::domain::sessions::user_messages::last_user_message_id;
use crate::domain::ws_session::runtime::helpers::broadcast_session_error;
use crate::error::AppError;

/// Not every provider reports its limits while it works, and none reports
/// all of them: a turn's end reads them again at most this often.
const AFTER_TURN_AGE: Duration = Duration::from_secs(120);

pub(crate) struct EndedTurn {
    pub provider: String,
    pub profile: Option<String>,
    pub feature_id: i64,
    pub session_id: i64,
    /// The provider's error code (possibly unnamed) when the turn failed.
    pub failure: Option<Option<String>>,
}

/// Runs beside the conversation: the read starts the provider's CLI.
pub(crate) fn after_turn(state: &AppState, turn: EndedTurn) {
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(error) = settle(&state, &turn).await {
            tracing::error!(turn.session_id, %error, "could not check the account's limits after a turn");
            if turn.failure.is_some() {
                broadcast_session_error(
                    &state.ws_feature_senders,
                    turn.feature_id,
                    "QUOTA_CHECK_FAILED",
                    format!("Could not check whether a usage limit ended this turn: {error}"),
                )
                .await;
            }
        }
    });
}

async fn settle(state: &AppState, turn: &EndedTurn) -> Result<(), AppError> {
    let (account, adapter) = QuotaAccount::resolve(&turn.provider, turn.profile.as_deref())?;
    settle_for(state, turn, &account, &adapter).await
}

async fn settle_for(
    state: &AppState,
    turn: &EndedTurn,
    account: &QuotaAccount,
    adapter: &ProviderAdapterHandle,
) -> Result<(), AppError> {
    let Some(code) = &turn.failure else {
        if state
            .quotas
            .tracked_age(account)
            .is_some_and(|age| age >= AFTER_TURN_AGE)
        {
            state
                .quotas
                .read(adapter.clone(), account, AFTER_TURN_AGE)
                .await;
        }
        return Ok(());
    };
    if adapter.quota().is_none() {
        return Ok(());
    }
    // Before the read: a prompt sent while it runs withdraws the offer.
    let last_user_message_id = last_user_message_id(&state.read_pool, turn.session_id).await?;
    let Some(resets_at) = limit_reset(state, adapter, account, turn, code).await? else {
        return Ok(());
    };
    let offered = pauses::offer(
        &state.write_pool,
        &StoppedTurn {
            feature_id: turn.feature_id,
            session_id: turn.session_id,
            account,
            resets_at,
            last_user_message_id,
        },
    )
    .await?;
    if offered {
        state.quotas.announce_pause(turn.feature_id);
    }
    Ok(())
}

/// When the limit that ended the turn resets; `None` when none did, or when
/// its reset is unknown and there is no moment to resume at.
async fn limit_reset(
    state: &AppState,
    adapter: &ProviderAdapterHandle,
    account: &QuotaAccount,
    turn: &EndedTurn,
    code: &Option<String>,
) -> Result<Option<i64>, AppError> {
    let quota = state
        .quotas
        .read(adapter.clone(), account, Duration::ZERO)
        .await;
    let named = code.as_deref().is_some_and(|code| {
        adapter
            .quota()
            .is_some_and(|source| source.may_be_limit_error(code))
    });
    let mut reset = None;
    if let Some(snapshot) = &quota.snapshot {
        let model: Option<String> = sqlx::query_scalar(
            "SELECT COALESCE(reported_model, model) FROM agent_sessions WHERE id = ?",
        )
        .bind(turn.session_id)
        .fetch_one(&state.read_pool)
        .await?;
        let now = chrono::Utc::now().timestamp();
        reset = if named {
            snapshot.refused_until(now, model.as_deref())
        } else {
            snapshot.blocked_until(now, model.as_deref())
        };
    }
    match quota.error {
        // Perhaps a limit, and the figures that would tell are missing.
        Some(error) if named && reset.is_none() => Err(AppError::ServiceUnavailable(error)),
        _ => Ok(reset),
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{snapshot, window, FakeProvider};
    use super::*;
    use crate::domain::agents::adapter::{QuotaCredits, QuotaReading, QuotaSnapshot, RuntimeError};
    use crate::domain::schedules::repository::test_support::fixture;

    struct Case {
        state: AppState,
        turn: EndedTurn,
        account: QuotaAccount,
    }

    async fn case(failure: Option<Option<&str>>) -> Case {
        let (pool, _, feature_id) = fixture().await;
        let session_id: i64 = sqlx::query_scalar(
            "INSERT INTO agent_sessions (feature_id, agent_type, status, model)
             VALUES (?, 'session', 'completed', 'big-1') RETURNING id",
        )
        .bind(feature_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        Case {
            state: AppState::with_pool(pool),
            turn: EndedTurn {
                provider: "fake".into(),
                profile: None,
                feature_id,
                session_id,
                failure: failure.map(|code| code.map(ToOwned::to_owned)),
            },
            account: QuotaAccount {
                provider: "fake".into(),
                profile: None,
            },
        }
    }

    impl Case {
        async fn offered_after(&self, reading: QuotaSnapshot) -> Option<i64> {
            let provider = FakeProvider::answering([Ok(QuotaReading::Available(reading))]);
            settle_for(&self.state, &self.turn, &self.account, &provider.handle())
                .await
                .unwrap();
            pauses::offered(&self.state.read_pool, self.turn.feature_id)
                .await
                .unwrap()
                .map(|pause| pause.resets_at)
        }
    }

    fn in_an_hour() -> i64 {
        chrono::Utc::now().timestamp() + 3600
    }

    #[tokio::test]
    async fn a_turn_a_full_window_ended_offers_its_reset() {
        let case = case(Some(Some("LIMIT"))).await;
        let mut changes = case.state.quotas.subscribe();
        let reset = in_an_hour();
        let full = snapshot(vec![window("short", 100.0, reset)]);
        assert_eq!(case.offered_after(full).await, Some(reset));
        let mut announced = Vec::new();
        while let Ok(change) = changes.try_recv() {
            announced.extend(change.feature_id);
        }
        assert_eq!(announced, [case.turn.feature_id]);
    }

    #[tokio::test]
    async fn a_passing_refusal_offers_nothing() {
        let case = case(Some(Some("LIMIT"))).await;
        let room = snapshot(vec![window("short", 60.0, in_an_hour())]);
        assert_eq!(case.offered_after(room).await, None);
    }

    #[tokio::test]
    async fn an_unrelated_failure_is_not_blamed_on_a_limit_credits_cover() {
        let paid = |reset| QuotaSnapshot {
            credits: Some(QuotaCredits {
                available: true,
                ..Default::default()
            }),
            ..snapshot(vec![window("short", 100.0, reset)])
        };
        let reset = in_an_hour();
        let unrelated = case(Some(Some("CRASH"))).await;
        assert_eq!(unrelated.offered_after(paid(reset)).await, None);
        // The provider said it was the limit: the credits did not help.
        let refused = case(Some(Some("LIMIT"))).await;
        assert_eq!(refused.offered_after(paid(reset)).await, Some(reset));
    }

    #[tokio::test]
    async fn a_reset_nobody_knows_offers_nothing() {
        let case = case(Some(None)).await;
        let mut full = window("short", 100.0, 0);
        full.resets_at = None;
        assert_eq!(case.offered_after(snapshot(vec![full])).await, None);
    }

    #[tokio::test]
    async fn a_refusal_nobody_could_check_is_said_and_another_failure_is_not() {
        for (code, told) in [("LIMIT", true), ("CRASH", false)] {
            let case = case(Some(Some(code))).await;
            let provider = FakeProvider::answering([Err(RuntimeError::new("offline"))]);
            let settled =
                settle_for(&case.state, &case.turn, &case.account, &provider.handle()).await;
            assert_eq!(settled.is_err(), told, "{code}");
        }
    }

    #[tokio::test]
    async fn a_finished_turn_reads_again_only_what_someone_watches() {
        let case = case(None).await;
        // Nothing below waits on the database, whose timeouts need the clock.
        tokio::time::pause();
        let reading = || {
            Ok(QuotaReading::Available(snapshot(vec![window(
                "short", 1.0, 1,
            )])))
        };
        let provider = FakeProvider::answering([reading(), reading()]);
        let adapter = provider.handle();
        let settle = || settle_for(&case.state, &case.turn, &case.account, &adapter);
        settle().await.unwrap();
        assert_eq!(provider.reads(), 0, "nobody asked about this account");

        let watch = Duration::from_secs(600);
        case.state
            .quotas
            .read(provider.handle(), &case.account, watch)
            .await;
        settle().await.unwrap();
        assert_eq!(provider.reads(), 1, "just read");
        tokio::time::advance(AFTER_TURN_AGE).await;
        settle().await.unwrap();
        assert_eq!(provider.reads(), 2);
    }
}
