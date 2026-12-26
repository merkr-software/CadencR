//! Usage limits of the user's provider accounts, and the conversations a
//! spent limit stopped.
//!
//! A limit belongs to an account (a provider and one of its profiles), so
//! every conversation on that profile shares one reading, held in memory
//! ([`book`]): it is worth nothing after a restart. What does survive one is a
//! conversation left waiting for a reset ([`pauses`]).

mod account;
pub(crate) mod book;
pub mod models;
mod pauses;
pub mod routes;
mod turn_end;

pub use account::QuotaAccount;
pub(crate) use turn_end::after_turn;

use crate::domain::schedules::service::announce_changed;
use crate::domain::schedules::state::SchedulesState;
use crate::error::AppError;

/// The user is sending `message_uuid` themselves: drop the resume they had
/// planned for this conversation, which would otherwise start a second turn at
/// the reset. Messages Cadencr or an agent sends must not call this.
pub(crate) async fn user_took_over(
    state: &SchedulesState,
    session_id: i64,
    message_uuid: &str,
) -> Result<(), AppError> {
    // Every prompt comes through here, and hardly any finds one to cancel:
    // look first, without waiting for the only writer.
    let Some(id) = pauses::planned_resume(&state.read_pool, session_id, message_uuid).await? else {
        return Ok(());
    };
    if pauses::cancel_resume(&state.write_pool, id).await? {
        announce_changed(state, &[id]);
    }
    Ok(())
}

/// The user has schedule `id` sent without waiting. A resume goes out once, so
/// the reset must no longer send it, even while this run is under way. True when
/// it is one: a failed run then calls [`resume_failed`].
pub(crate) async fn taking_by_hand(state: &SchedulesState, id: i64) -> Result<bool, AppError> {
    pauses::take_resume(&state.write_pool, id).await
}

pub(crate) async fn resume_failed(state: &SchedulesState, id: i64) -> Result<(), AppError> {
    if let Some(feature_id) = pauses::offer_again(&state.write_pool, id).await? {
        state.quotas.announce_pause(feature_id);
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_support {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use crate::domain::agents::adapter::{
        AgentRuntimeAdapter, AgentRuntimeSession, QuotaReading, QuotaSnapshot, QuotaSource,
        QuotaWindow, RuntimeError, RuntimeSpawnConfig,
    };
    use crate::domain::agents::providers::ProviderAdapterHandle;
    use crate::domain::agents::runtime::ProviderCatalogEntry;

    pub(crate) fn window(id: &str, used: f64, resets_at: i64) -> QuotaWindow {
        QuotaWindow::builder(id)
            .duration_minutes(300)
            .used_percent(used)
            .resets_at(resets_at)
            .reached(used >= 100.0)
            .build()
    }

    pub(crate) fn snapshot(windows: Vec<QuotaWindow>) -> QuotaSnapshot {
        QuotaSnapshot {
            windows,
            ..Default::default()
        }
    }

    /// Answers each read with the next of `answers`.
    #[derive(Default)]
    pub(crate) struct FakeProvider {
        pub answers: Mutex<VecDeque<Result<QuotaReading, RuntimeError>>>,
        pub reads: AtomicUsize,
    }

    impl FakeProvider {
        pub fn answering(
            answers: impl IntoIterator<Item = Result<QuotaReading, RuntimeError>>,
        ) -> Arc<Self> {
            Arc::new(Self {
                answers: Mutex::new(answers.into_iter().collect()),
                reads: AtomicUsize::new(0),
            })
        }

        pub fn handle(self: &Arc<Self>) -> ProviderAdapterHandle {
            ProviderAdapterHandle::Owned(self.clone())
        }

        pub fn reads(&self) -> usize {
            self.reads.load(Ordering::SeqCst)
        }
    }

    #[async_trait::async_trait]
    impl QuotaSource for FakeProvider {
        async fn read_quota(&self, _: Option<&str>) -> Result<QuotaReading, RuntimeError> {
            self.reads.fetch_add(1, Ordering::SeqCst);
            tokio::task::yield_now().await;
            self.answers
                .lock()
                .unwrap()
                .pop_front()
                .expect("an unexpected read")
        }

        fn may_be_limit_error(&self, code: &str) -> bool {
            code == "LIMIT"
        }
    }

    #[async_trait::async_trait]
    impl AgentRuntimeAdapter for FakeProvider {
        fn catalog_entry(&self) -> ProviderCatalogEntry {
            unreachable!("quotas need no catalog")
        }

        async fn spawn(
            &self,
            _: serde_json::Value,
            _: RuntimeSpawnConfig,
        ) -> Result<Box<dyn AgentRuntimeSession>, RuntimeError> {
            unreachable!("reading quotas starts no session")
        }

        fn quota(&self) -> Option<&dyn QuotaSource> {
            Some(self)
        }
    }
}
