//! The last reading of every account asked about, shared by all viewers.
//! Reading one starts the provider's CLI, so simultaneous requests share a
//! read and a recent one answers the next.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::{broadcast, Semaphore};
use tokio::time::Instant;

use super::models::{AccountQuota, QuotaChangedEvent};
use super::QuotaAccount;
use crate::domain::agents::adapter::{QuotaReading, QuotaSnapshot, QuotaUnavailable, RuntimeError};
use crate::domain::agents::providers::ProviderAdapterHandle;
use crate::domain::agents::state::AccountListener;
use crate::shared::discard::IgnoreClosed;
use crate::shared::keyed_locks::KeyedLocks;

/// How long a failed read answers for, so that a CLI that cannot start is not
/// started again by every view that opens.
const FAILURE_AGE: Duration = Duration::from_secs(30);

/// Accounts read at once: each read starts a CLI, and a page can ask for every
/// profile of every provider.
const READS_AT_ONCE: usize = 2;

#[derive(Debug, Default)]
struct Entry {
    reading: Option<QuotaReading>,
    /// When the figures shown were received, in Unix seconds.
    read_at: Option<i64>,
    /// The last whole reading: a live update only covers some windows.
    whole_at: Option<Instant>,
    /// The same on the clock the resets are on.
    whole_read_at: Option<i64>,
    failure: Option<(Instant, String)>,
    /// When the last read, failed or not, started.
    asked_at: Option<Instant>,
}

impl Entry {
    /// Whether this still answers a request that accepts `max_age`.
    fn answers(&self, max_age: Duration) -> bool {
        match &self.failure {
            Some((at, _)) => at.elapsed() < max_age.min(FAILURE_AGE),
            None => self.whole_at.is_some_and(|at| at.elapsed() < max_age) && !self.outlived(),
        }
    }

    /// One of its windows reset since it was last asked about.
    fn outlived(&self) -> bool {
        let (Some(QuotaReading::Available(snapshot)), Some(read_at)) =
            (&self.reading, self.whole_read_at)
        else {
            return false;
        };
        let now = chrono::Utc::now().timestamp();
        let mut resets = snapshot.windows.iter().filter_map(|w| w.resets_at);
        resets.any(|reset| reset > read_at && reset <= now)
    }

    /// Take in a whole reading, without losing what only a session could tell.
    fn accept(&mut self, reading: QuotaReading) {
        let now = chrono::Utc::now().timestamp();
        self.whole_at = Some(Instant::now());
        self.whole_read_at = Some(now);
        self.failure = None;
        let Some(QuotaReading::Available(known)) = &self.reading else {
            self.reading = Some(reading);
            self.read_at = Some(now);
            return;
        };
        let reading = match reading {
            // The provider only reports its limits while it works.
            QuotaReading::Unavailable(QuotaUnavailable::NotSupported) => return,
            QuotaReading::Available(mut whole) => {
                whole.keep_refusals(known);
                QuotaReading::Available(whole)
            }
            none => none,
        };
        self.reading = Some(reading);
        self.read_at = Some(now);
    }

    fn describe(&self, account: &QuotaAccount) -> AccountQuota {
        let (snapshot, unavailable) = match &self.reading {
            Some(QuotaReading::Available(snapshot)) => (Some(snapshot.clone()), None),
            Some(QuotaReading::Unavailable(why)) => (None, Some(*why)),
            None => (None, None),
        };
        AccountQuota {
            provider: account.provider.clone(),
            profile: account.profile.clone(),
            snapshot,
            unavailable,
            read_at: self.read_at,
            error: self.failure.as_ref().map(|(_, message)| message.clone()),
        }
    }
}

#[derive(Debug)]
pub struct QuotaBook {
    entries: Mutex<HashMap<QuotaAccount, Entry>>,
    reads: KeyedLocks<QuotaAccount>,
    slots: Semaphore,
    /// Profile edits, which make a read under way worthless.
    edits: AtomicU64,
    changes: broadcast::Sender<QuotaChangedEvent>,
}

impl Default for QuotaBook {
    fn default() -> Self {
        Self {
            entries: Mutex::default(),
            reads: KeyedLocks::default(),
            slots: Semaphore::new(READS_AT_ONCE),
            edits: AtomicU64::default(),
            changes: broadcast::channel(32).0,
        }
    }
}

impl QuotaBook {
    pub fn subscribe(&self) -> broadcast::Receiver<QuotaChangedEvent> {
        self.changes.subscribe()
    }

    pub(super) fn announce_pause(&self, feature_id: i64) {
        self.changes
            .send(QuotaChangedEvent {
                feature_id: Some(feature_id),
                ..Default::default()
            })
            .ignore_closed();
    }

    /// The account's limits, read again unless the last reading is younger
    /// than `max_age` or one started since this call already ended. The
    /// read goes on when the caller gives up, for the next one to find.
    pub async fn read(
        self: &Arc<Self>,
        adapter: ProviderAdapterHandle,
        account: &QuotaAccount,
        max_age: Duration,
    ) -> AccountQuota {
        let asked_at = Instant::now();
        let read = tokio::spawn({
            let (book, account) = (Arc::clone(self), account.clone());
            async move {
                book.read_shared(&adapter, &account, max_age, asked_at)
                    .await
            }
        });
        read.await.unwrap_or_else(|error| {
            self.record(account, asked_at, Err(RuntimeError::new(error.to_string())))
        })
    }

    async fn read_shared(
        &self,
        adapter: &ProviderAdapterHandle,
        account: &QuotaAccount,
        max_age: Duration,
        asked_at: Instant,
    ) -> AccountQuota {
        let lock = self.reads.lock_for(account).await;
        let _reading = lock.lock().await;
        if let Some(entry) = self.entries().get(account) {
            if entry.answers(max_age) || entry.asked_at >= Some(asked_at) {
                return entry.describe(account);
            }
        }
        let _slot = self.slots.acquire().await;
        loop {
            let edits = self.edits.load(Ordering::SeqCst);
            let started = Instant::now();
            let read = match adapter.quota() {
                Some(source) => source.read_quota(account.profile.as_deref()).await,
                None => Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported)),
            };
            // A profile edited meanwhile may sign in with another account.
            if self.edits.load(Ordering::SeqCst) == edits {
                return self.record(account, started, read);
            }
        }
    }

    fn record(
        &self,
        account: &QuotaAccount,
        started: Instant,
        read: Result<QuotaReading, RuntimeError>,
    ) -> AccountQuota {
        self.change(account, |entry| {
            entry.asked_at = Some(started);
            match read {
                Ok(reading) => entry.accept(reading),
                Err(error) => {
                    tracing::warn!(provider = %account.provider, %error, "could not read the account's usage limits");
                    entry.failure = Some((Instant::now(), error.to_string()));
                }
            }
        })
    }

    /// Apply what a running agent reported of its account.
    pub fn update(&self, account: &QuotaAccount, update: &QuotaSnapshot) {
        self.change(account, |entry| {
            match &mut entry.reading {
                Some(QuotaReading::Available(snapshot)) => snapshot.merge(update),
                reading => *reading = Some(QuotaReading::Available(update.clone())),
            }
            entry.read_at = Some(chrono::Utc::now().timestamp());
        });
    }

    /// The provider's selected profile changed, or `edited` did: it may now
    /// sign in with another account, whose limits these are not.
    pub(crate) fn account_changed(&self, provider: &str, edited: Option<&str>) {
        if let Some(profile) = edited {
            self.edits.fetch_add(1, Ordering::SeqCst);
            self.entries().remove(&QuotaAccount {
                provider: provider.to_owned(),
                profile: Some(profile.to_owned()),
            });
        }
        self.announce(provider);
    }

    /// [`Self::account_changed`], for the agents domain to call.
    pub(crate) fn account_listener(self: &Arc<Self>) -> AccountListener {
        let book = Arc::clone(self);
        Arc::new(move |provider, edited| book.account_changed(provider, edited))
    }

    fn announce(&self, provider: &str) {
        self.changes
            .send(QuotaChangedEvent {
                provider: Some(provider.to_owned()),
                ..Default::default()
            })
            .ignore_closed();
    }

    /// The age of the last whole reading of an account that has limits;
    /// `None` when nobody asked about it or it has none.
    pub(super) fn tracked_age(&self, account: &QuotaAccount) -> Option<Duration> {
        let entries = self.entries();
        let entry = entries.get(account)?;
        matches!(entry.reading, Some(QuotaReading::Available(_)))
            .then(|| entry.whole_at.map(|at| at.elapsed()))
            .flatten()
    }

    fn change(&self, account: &QuotaAccount, apply: impl FnOnce(&mut Entry)) -> AccountQuota {
        let (before, after) = {
            let mut entries = self.entries();
            let entry = entries.entry(account.clone()).or_default();
            let before = entry.describe(account);
            apply(entry);
            (before, entry.describe(account))
        };
        // The time alone is no news: viewers would all read again for nothing.
        let same = AccountQuota {
            read_at: before.read_at,
            ..after.clone()
        } == before;
        if !same {
            self.announce(&account.provider);
        }
        after
    }

    fn entries(&self) -> MutexGuard<'_, HashMap<QuotaAccount, Entry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{snapshot, window, FakeProvider};
    use super::*;

    const MINUTE: Duration = Duration::from_secs(60);

    fn account(profile: &str) -> QuotaAccount {
        QuotaAccount {
            provider: "fake".into(),
            profile: Some(profile.into()),
        }
    }

    fn used(quota: &AccountQuota) -> Vec<Option<f64>> {
        let snapshot = quota.snapshot.as_ref().unwrap();
        snapshot.windows.iter().map(|w| w.used_percent).collect()
    }

    fn available(percent: f64) -> Result<QuotaReading, RuntimeError> {
        Ok(QuotaReading::Available(snapshot(vec![window(
            "short", percent, 100,
        )])))
    }

    #[tokio::test]
    async fn a_profile_changed_in_the_agents_domain_is_announced() {
        let pool = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        let state = crate::app_state::AppState::with_pool(pool);
        let mut changes = state.quotas.subscribe();
        state.agents.account_changed("fake", Some("work"));
        assert_eq!(
            changes.try_recv().unwrap().provider.as_deref(),
            Some("fake")
        );
    }

    #[tokio::test(start_paused = true)]
    async fn simultaneous_and_recent_requests_share_one_read() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([available(10.0), available(20.0)]);
        let work = account("work");
        let (first, second) = tokio::join!(
            book.read(provider.handle(), &work, Duration::ZERO),
            book.read(provider.handle(), &work, Duration::ZERO)
        );
        assert_eq!(first, second);
        book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(provider.reads(), 1);

        tokio::time::advance(MINUTE).await;
        let later = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(used(&later), [Some(20.0)]);
    }

    #[tokio::test]
    async fn figures_from_before_a_reset_are_read_again() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([available(97.0), available(1.0)]);
        let work = account("work");
        book.read(provider.handle(), &work, MINUTE).await;
        let now = chrono::Utc::now().timestamp();
        let mut expired = snapshot(vec![window("short", 97.0, 100)]);
        expired.windows[0].resets_at = Some(now - 1);
        {
            let mut entries = book.entries();
            let entry = entries.get_mut(&work).unwrap();
            entry.reading = Some(QuotaReading::Available(expired));
            entry.whole_read_at = Some(now - 10);
        }
        let quota = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!((used(&quota), provider.reads()), (vec![Some(1.0)], 2));
    }

    #[tokio::test]
    async fn accounts_do_not_share_figures() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([available(10.0), available(80.0)]);
        let work = book.read(provider.handle(), &account("work"), MINUTE).await;
        let home = book.read(provider.handle(), &account("home"), MINUTE).await;
        assert_eq!(
            (used(&work), used(&home)),
            (vec![Some(10.0)], vec![Some(80.0)])
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_read_keeps_the_last_figures_and_is_retried() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([
            available(10.0),
            Err(RuntimeError::new("offline")),
            available(12.0),
        ]);
        let work = account("work");
        let read_at = book.read(provider.handle(), &work, MINUTE).await.read_at;
        tokio::time::advance(MINUTE).await;
        let failed = book.read(provider.handle(), &work, MINUTE).await;
        assert!(failed.error.as_deref().unwrap().contains("offline"));
        assert_eq!((used(&failed), failed.read_at), (vec![Some(10.0)], read_at));
        assert_eq!(book.read(provider.handle(), &work, MINUTE).await, failed);

        tokio::time::advance(FAILURE_AGE).await;
        let recovered = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(
            (used(&recovered), recovered.error),
            (vec![Some(12.0)], None)
        );
    }

    #[tokio::test]
    async fn a_provider_without_quotas_is_unavailable_not_unused() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([Ok(QuotaReading::Unavailable(
            QuotaUnavailable::NotApplicable,
        ))]);
        let quota = book.read(provider.handle(), &account("work"), MINUTE).await;
        assert_eq!(quota.snapshot, None);
        assert_eq!(quota.unavailable, Some(QuotaUnavailable::NotApplicable));
        assert_eq!(book.tracked_age(&account("work")), None);
    }

    #[tokio::test]
    async fn a_live_update_is_announced_once_and_does_not_replace_a_whole_reading() {
        let book = Arc::new(QuotaBook::default());
        let mut changes = book.subscribe();
        let work = account("work");
        let update = snapshot(vec![window("short", 55.0, 100)]);
        book.update(&work, &update);
        book.update(&work, &update);
        assert_eq!(
            changes.try_recv().unwrap().provider.as_deref(),
            Some("fake")
        );
        assert!(changes.try_recv().is_err(), "the same figures are no news");

        // Only one window was heard of: a viewer still gets all of them.
        let whole = snapshot(vec![window("short", 56.0, 100), window("long", 9.0, 900)]);
        let provider = FakeProvider::answering([Ok(QuotaReading::Available(whole))]);
        let quota = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(used(&quota), [Some(56.0), Some(9.0)]);
    }

    #[tokio::test]
    async fn figures_only_sessions_report_survive_a_read() {
        let book = Arc::new(QuotaBook::default());
        let work = account("work");
        let reset = chrono::Utc::now().timestamp() + 3600;
        let mut full = window("short", 99.0, reset);
        full.reached = true;
        book.update(&work, &snapshot(vec![full]));
        let provider = FakeProvider::answering([
            Ok(QuotaReading::Unavailable(QuotaUnavailable::NotSupported)),
            Ok(QuotaReading::Available(snapshot(vec![window(
                "short", 99.0, reset,
            )]))),
            Ok(QuotaReading::Unavailable(QuotaUnavailable::NotApplicable)),
        ]);
        let read = || book.read(provider.handle(), &work, Duration::ZERO);
        for _ in 0..2 {
            assert!(read().await.snapshot.unwrap().windows[0].reached);
        }
        // Signed in another way: the old plan's figures are gone.
        assert_eq!(read().await.snapshot, None);
    }

    #[tokio::test]
    async fn a_read_outlives_the_caller_that_gave_up() {
        let book = Arc::new(QuotaBook::default());
        let work = account("work");
        let provider = FakeProvider::answering([available(10.0)]);
        tokio::select! {
            biased;
            _ = book.read(provider.handle(), &work, MINUTE) => panic!("read at once"),
            () = std::future::ready(()) => {}
        }
        let quota = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!((used(&quota), provider.reads()), (vec![Some(10.0)], 1));
    }

    #[tokio::test]
    async fn an_edited_profile_forgets_its_former_account() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([available(10.0), available(80.0)]);
        let work = account("work");
        book.read(provider.handle(), &work, MINUTE).await;
        let mut changes = book.subscribe();
        book.account_changed("fake", None);
        book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(provider.reads(), 1, "another profile was selected");
        while changes.try_recv().is_ok() {}
        book.account_changed("fake", Some("work"));
        assert_eq!(
            changes.try_recv().unwrap().provider.as_deref(),
            Some("fake")
        );
        let quota = book.read(provider.handle(), &work, MINUTE).await;
        assert_eq!(used(&quota), [Some(80.0)]);
    }

    #[tokio::test]
    async fn a_profile_edited_during_a_read_is_read_again() {
        let book = Arc::new(QuotaBook::default());
        let provider = FakeProvider::answering([available(10.0), available(80.0)]);
        let work = account("work");
        // The first read is under way (it yields once) when the profile changes.
        let (quota, ()) = tokio::join!(book.read(provider.handle(), &work, MINUTE), async {
            while provider.reads() == 0 {
                tokio::task::yield_now().await;
            }
            book.account_changed("fake", Some("work"));
        });
        assert_eq!((used(&quota), provider.reads()), (vec![Some(80.0)], 2));
    }
}
