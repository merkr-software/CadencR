//! One-time startup conversion of a legacy database to incremental vacuum.
//!
//! Databases created before incremental mode use `auto_vacuum=NONE`: SQLite
//! keeps pages freed by maintenance on its freelist, and only a full `VACUUM`
//! returns them to the filesystem. That rewrite cannot run while the service
//! serves requests, so background maintenance requests one for the next
//! startup once enough space is free ([`PageStats::worth_full_vacuum`]). It
//! runs after the initial lossless optimization has finished, before the read
//! pool or HTTP server exists, and also switches the database to
//! `auto_vacuum=INCREMENTAL`. From then on background maintenance reclaims
//! space chunk by chunk ([`super::free_pages`]) and startup never rewrites the
//! database again.

use std::path::Path;

use anyhow::Context as _;
use sqlx::SqlitePool;

use super::free_pages::{AutoVacuum, PageStats};
use super::state;
use crate::shared::db::QuickCheckError;
use crate::shared::startup_progress::{run_phase, StartupStep};
use crate::shared::{db, disk_space};

#[derive(Debug)]
pub enum DatabaseCompactionError {
    Integrity(QuickCheckError),
    Operational(anyhow::Error),
}

impl std::fmt::Display for DatabaseCompactionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Integrity(error) => error.fmt(formatter),
            Self::Operational(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for DatabaseCompactionError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Integrity(error) => Some(error),
            Self::Operational(error) => Some(error.as_ref()),
        }
    }
}

impl From<anyhow::Error> for DatabaseCompactionError {
    fn from(error: anyhow::Error) -> Self {
        Self::Operational(error)
    }
}

/// The startup's view of `DATABASE_COMPACTION_REQUESTED`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Request {
    None,
    Requested,
    /// A `VACUUM` ran, or may have, without its check passing.
    VerifyPending,
    /// The value could not be read, so it may hide a pending verification.
    Unreadable,
}

impl Request {
    async fn read(pool: &SqlitePool) -> Self {
        match state::try_get(pool, state::DATABASE_COMPACTION_REQUESTED).await {
            Ok(value) => match value.as_deref() {
                Some(state::DATABASE_COMPACTION_VERIFY_PENDING) => Self::VerifyPending,
                Some("1") => Self::Requested,
                _ => Self::None,
            },
            // A fresh database, or one older than maintenance: nothing ran.
            Err(sqlx::Error::Database(error)) if error.message().starts_with("no such table") => {
                Self::None
            }
            Err(error) => {
                tracing::warn!(
                    "cannot read the database compaction state, checking integrity: {error}"
                );
                Self::Unreadable
            }
        }
    }

    fn needs_check(self) -> bool {
        matches!(self, Self::VerifyPending | Self::Unreadable)
    }
}

/// Check, right after the database opens and before migrations back it up or
/// change it, a database whose conversion was never verified. Passing turns
/// the pending verification back into a plain request for
/// [`run_if_requested`]. Corruption, or a check that cannot run, is an
/// [`DatabaseCompactionError::Integrity`] error: startup must stop.
pub async fn verify_if_pending(pool: &SqlitePool) -> Result<(), DatabaseCompactionError> {
    let request = Request::read(pool).await;
    if !request.needs_check() {
        return Ok(());
    }
    run_phase(StartupStep::CheckIntegrity, ensure_verified(pool)).await?;
    if request == Request::VerifyPending {
        state::try_set(pool, state::DATABASE_COMPACTION_REQUESTED, "1")
            .await
            .context("record the verified database")?;
    }
    Ok(())
}

/// Convert a legacy database to incremental vacuum if a completed maintenance
/// sweep left enough free pages to justify a rewrite. Returns bytes actually
/// removed from the file.
///
/// Page statistics come from the database header, so a request that turns out
/// not to need a `VACUUM` (too little free space, or a database that is
/// already incremental) is cleared without scanning the file. The integrity
/// checks run only around a real `VACUUM`, or when verification is pending.
///
/// Verification pending is stored before the `VACUUM` and replaced only once
/// the check after it passed. That check runs whatever the `VACUUM` returned:
/// SQLite can report an error, a full disk for one, after committing the
/// conversion. A launch that finds verification pending, or cannot read the
/// request, checks first, whatever the database's `auto_vacuum` mode.
///
/// The operation never swaps, renames, truncates, or removes the database from
/// application code. SQLite performs its transactional `VACUUM` internally.
/// Operational failures before the rewrite leave the request set for a later
/// startup. Corruption, or a check that cannot run where one is required, is
/// classified as [`DatabaseCompactionError::Integrity`] so the caller stops
/// before accepting new writes.
pub async fn run_if_requested(
    pool: &SqlitePool,
    db_path: &Path,
) -> Result<u64, DatabaseCompactionError> {
    let request = Request::read(pool).await;
    if request.needs_check() {
        run_phase(StartupStep::VerifyIntegrity, ensure_verified(pool)).await?;
    }
    if !matches!(request, Request::Requested | Request::VerifyPending) {
        return Ok(0);
    }

    // Background maintenance may already have requested compaction while its
    // resumable initial pass is still incomplete. Preserve that request and
    // let the application open; the next startup after completion will retry.
    if state::get(pool, state::INITIAL_OPTIMIZATION_COMPLETED)
        .await
        .as_deref()
        != Some("1")
    {
        tracing::info!("database compaction deferred until initial optimization completes");
        return Ok(0);
    }

    let stats = PageStats::read(pool).await?;
    if stats.auto_vacuum != AutoVacuum::None || !stats.worth_full_vacuum() {
        // Incremental databases return free pages in the background; a
        // legacy one with little free space is not worth a full rewrite.
        state::set(pool, state::DATABASE_COMPACTION_REQUESTED, "0").await;
        return Ok(0);
    }

    let db_bytes = std::fs::metadata(db_path)
        .context("read database metadata before compaction")?
        .len();
    ensure_disk_space(db_path, stats)?;
    if !request.needs_check() {
        run_phase(StartupStep::CheckIntegrity, ensure_healthy(pool)).await?;
    }
    state::try_set(
        pool,
        state::DATABASE_COMPACTION_REQUESTED,
        state::DATABASE_COMPACTION_VERIFY_PENDING,
    )
    .await
    .context("record pending verification before VACUUM")?;
    tracing::info!(
        reclaimable_bytes = stats.reclaimable_bytes(),
        "compacting SQLite freelist and switching to incremental vacuum at startup"
    );
    let vacuum = run_phase(
        StartupStep::ReclaimSpace {
            bytes: stats.reclaimable_bytes(),
        },
        vacuum_into_incremental_mode(pool),
    )
    .await;
    run_phase(StartupStep::VerifyIntegrity, ensure_verified(pool)).await?;
    // A failed `VACUUM` keeps verification pending: the next launch checks
    // again before it retries.
    let checkpoint_problem = vacuum?;
    state::set(pool, state::DATABASE_COMPACTION_REQUESTED, "0").await;
    if let Some(problem) = checkpoint_problem {
        // The converted database is verified; SQLite's next checkpoints
        // finish shrinking the file and the WAL.
        tracing::warn!("database compaction: {problem}");
    }

    let after = std::fs::metadata(db_path)
        .context("read database metadata after compaction")?
        .len();
    Ok(db_bytes.saturating_sub(after))
}

/// `VACUUM` copies every live page into a temporary database, then writes
/// them all again through the WAL: it needs about twice the live data free,
/// plus a margin. Refusing early costs nothing; running out of space midway
/// costs the whole copy.
fn ensure_disk_space(db_path: &Path, stats: PageStats) -> anyhow::Result<()> {
    let dir = db_path
        .parent()
        .ok_or_else(|| anyhow::anyhow!("database path has no parent: {}", db_path.display()))?;
    let available = disk_space::available_bytes(dir).ok_or_else(|| {
        anyhow::anyhow!(
            "cannot determine free disk space for database compaction in {}",
            dir.display()
        )
    })?;
    let live = stats.live_bytes();
    let needed = live.saturating_mul(2).saturating_add(live / 10);
    if available < needed {
        return Err(anyhow::anyhow!(
            "not enough free disk space to compact the database safely: {} available, {} needed",
            disk_space::human_bytes(available),
            disk_space::human_bytes(needed)
        ));
    }
    Ok(())
}

/// `auto_vacuum` can move away from `NONE` only through a `VACUUM`, and the
/// pending mode lives on the connection, so both statements share one.
/// Returns a checkpoint problem to report once the database is verified.
async fn vacuum_into_incremental_mode(pool: &SqlitePool) -> anyhow::Result<Option<String>> {
    let mut conn = pool
        .acquire()
        .await
        .context("acquire connection for VACUUM")?;
    sqlx::query("PRAGMA auto_vacuum = INCREMENTAL")
        .execute(&mut *conn)
        .await
        .context("select incremental auto_vacuum before VACUUM")?;
    // SQLite commits the rewrite atomically: an error, a crash or a full disk
    // leaves either the original database or the complete converted one.
    sqlx::query(vacuum_sql())
        .execute(&mut *conn)
        .await
        .context("SQLite VACUUM failed; the database remains usable")?;
    // The rewrite went through the WAL. No reader exists yet, so a truncating
    // checkpoint shrinks the database file and empties the WAL right away
    // instead of leaving a second copy of the data on disk.
    let checkpoint = sqlx::query_as::<_, (i64, i64, i64)>("PRAGMA wal_checkpoint(TRUNCATE)")
        .fetch_one(&mut *conn)
        .await;
    Ok(checkpoint_problem(checkpoint))
}

/// `wal_checkpoint` reports `(busy, log, checkpointed)` frames; `-1` frames
/// outside WAL mode.
fn checkpoint_problem(result: Result<(i64, i64, i64), sqlx::Error>) -> Option<String> {
    match result {
        Ok((busy, log, checkpointed)) if busy != 0 || checkpointed < log => Some(format!(
            "checkpoint after VACUUM incomplete (busy {busy}, {checkpointed} of {log} WAL frames)"
        )),
        Ok(_) => None,
        Err(error) => Some(format!("checkpoint after VACUUM failed: {error}")),
    }
}

#[cfg(not(test))]
fn vacuum_sql() -> &'static str {
    "VACUUM"
}

/// Tests make the `VACUUM` fail with a real SQLite error.
#[cfg(test)]
fn vacuum_sql() -> &'static str {
    if test_hooks::FAIL_VACUUM.get() {
        "VACUUM missing_schema"
    } else {
        "VACUUM"
    }
}

/// `PRAGMA quick_check`, counted in tests.
async fn quick_check(pool: &SqlitePool) -> Result<(), QuickCheckError> {
    #[cfg(test)]
    test_hooks::CHECKS.set(test_hooks::CHECKS.get() + 1);
    db::run_quick_check(pool).await
}

#[cfg(test)]
mod test_hooks {
    use std::cell::Cell;

    thread_local! {
        pub(super) static CHECKS: Cell<u32> = const { Cell::new(0) };
        pub(super) static FAIL_VACUUM: Cell<bool> = const { Cell::new(false) };
    }
}

/// The check before a `VACUUM`: nothing was changed yet, so a check that
/// cannot run only skips the rewrite.
async fn ensure_healthy(pool: &SqlitePool) -> Result<(), DatabaseCompactionError> {
    match quick_check(pool).await {
        Ok(()) => Ok(()),
        Err(error @ QuickCheckError::Corrupt(_)) => Err(DatabaseCompactionError::Integrity(error)),
        Err(error @ QuickCheckError::Query(_)) => Err(DatabaseCompactionError::Operational(
            anyhow::Error::new(error),
        )),
    }
}

/// A check the database cannot open without: after a `VACUUM`, or when one
/// may have run unverified. If it cannot run, the database stays unverified,
/// so that is an integrity failure too.
async fn ensure_verified(pool: &SqlitePool) -> Result<(), DatabaseCompactionError> {
    quick_check(pool)
        .await
        .map_err(DatabaseCompactionError::Integrity)
}

#[cfg(test)]
mod tests {
    use super::super::free_pages::legacy_pool as open_pool;
    use super::*;

    async fn file_pool(path: &Path) -> SqlitePool {
        let pool = open_pool(path).await;
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             CREATE TABLE payloads (id INTEGER PRIMARY KEY, body BLOB NOT NULL); \
             CREATE TABLE payload_refs (\
                 id INTEGER PRIMARY KEY, \
                 payload_id INTEGER NOT NULL REFERENCES payloads(id), \
                 label TEXT NOT NULL\
             ); \
             CREATE INDEX idx_payload_refs_payload_id ON payload_refs(payload_id);",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool
    }

    async fn seed_fragmented_payloads(pool: &SqlitePool) -> Vec<u8> {
        let payload = vec![0xAB; 128 * 1024];
        for id in 1..=24i64 {
            sqlx::query("INSERT INTO payloads (id, body) VALUES (?, ?)")
                .bind(id)
                .bind(&payload)
                .execute(pool)
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM payloads WHERE id <= 20")
            .execute(pool)
            .await
            .unwrap();
        payload
    }

    #[tokio::test]
    async fn vacuum_reclaims_only_free_pages_and_preserves_rows() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        let payload = seed_fragmented_payloads(&pool).await;
        for id in 21..=24i64 {
            sqlx::query("INSERT INTO payload_refs (id, payload_id, label) VALUES (?, ?, ?)")
                .bind(id)
                .bind(id)
                .bind(format!("reference-{id}"))
                .execute(&pool)
                .await
                .unwrap();
        }
        state::set(&pool, state::DATABASE_COMPACTION_REQUESTED, "1").await;
        state::set(&pool, state::INITIAL_OPTIMIZATION_COMPLETED, "1").await;
        let schema_before = sqlite_schema(&pool).await;

        let before = std::fs::metadata(tmp.path()).unwrap().len();
        let reclaimed = run_if_requested(&pool, tmp.path()).await.unwrap();
        let after = std::fs::metadata(tmp.path()).unwrap().len();

        assert!(reclaimed > 0);
        assert!(after < before);
        let remaining =
            sqlx::query_as::<_, (i64, Vec<u8>)>("SELECT id, body FROM payloads ORDER BY id")
                .fetch_all(&pool)
                .await
                .unwrap();
        assert_eq!(remaining.len(), 4);
        for (offset, (id, body)) in remaining.iter().enumerate() {
            assert_eq!(*id, 21 + offset as i64);
            assert_eq!(body, &payload);
        }
        let refs = sqlx::query_as::<_, (i64, i64, String)>(
            "SELECT id, payload_id, label FROM payload_refs ORDER BY id",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            refs,
            (21..=24)
                .map(|id| (id, id, format!("reference-{id}")))
                .collect::<Vec<_>>()
        );
        assert_eq!(sqlite_schema(&pool).await, schema_before);
        let foreign_key_errors = sqlx::query_scalar::<_, String>("PRAGMA foreign_key_check")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert!(foreign_key_errors.is_empty());
        assert_eq!(
            state::get(&pool, state::DATABASE_COMPACTION_REQUESTED)
                .await
                .as_deref(),
            Some("0")
        );
        db::run_quick_check(&pool).await.unwrap();
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::Incremental);
    }

    async fn auto_vacuum(pool: &SqlitePool) -> AutoVacuum {
        PageStats::read(pool).await.unwrap().auto_vacuum
    }

    async fn free_pages(pool: &SqlitePool) -> u64 {
        PageStats::read(pool).await.unwrap().free_pages
    }

    async fn request_compaction(pool: &SqlitePool) {
        state::set(pool, state::DATABASE_COMPACTION_REQUESTED, "1").await;
        state::set(pool, state::INITIAL_OPTIMIZATION_COMPLETED, "1").await;
    }

    async fn requested(pool: &SqlitePool) -> Option<String> {
        state::get(pool, state::DATABASE_COMPACTION_REQUESTED).await
    }

    /// A NOT NULL violation that only an integrity check reports, so a
    /// `quick_check` run fails once the pool is reopened.
    async fn corrupt_behind_quick_check(pool: &SqlitePool) {
        sqlx::raw_sql(
            "CREATE TABLE flags (value); INSERT INTO flags VALUES (NULL); \
             PRAGMA writable_schema = ON; \
             UPDATE sqlite_schema SET sql = 'CREATE TABLE flags (value NOT NULL)' \
             WHERE name = 'flags'; \
             PRAGMA writable_schema = OFF;",
        )
        .execute(pool)
        .await
        .unwrap();
    }

    /// A startup that ran the `VACUUM` but never saw the check after it pass
    /// (it failed, the app quit during it, or the checkpoint errored) leaves
    /// the database incremental with verification pending: every later launch
    /// must still check it, and refuse it while it is corrupt.
    #[tokio::test]
    async fn a_pending_verification_is_checked_on_every_launch_until_it_passes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("converted.db");
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now')));",
        )
        .execute(&pool)
        .await
        .unwrap();
        state::set(
            &pool,
            state::DATABASE_COMPACTION_REQUESTED,
            state::DATABASE_COMPACTION_VERIFY_PENDING,
        )
        .await;
        state::set(&pool, state::INITIAL_OPTIMIZATION_COMPLETED, "1").await;
        corrupt_behind_quick_check(&pool).await;
        pool.close().await;

        for launch in 0..2 {
            let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
            assert_eq!(auto_vacuum(&pool).await, AutoVacuum::Incremental);
            let error = run_if_requested(&pool, &path).await.unwrap_err();
            assert!(
                matches!(error, DatabaseCompactionError::Integrity(_)),
                "launch {launch}: {error}"
            );
            assert_eq!(
                requested(&pool).await.as_deref(),
                Some(state::DATABASE_COMPACTION_VERIFY_PENDING),
                "launch {launch}"
            );
            pool.close().await;
        }

        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        sqlx::query("DELETE FROM flags")
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(run_if_requested(&pool, &path).await.unwrap(), 0);
        assert_eq!(requested(&pool).await.as_deref(), Some("0"));
        pool.close().await;
    }

    #[tokio::test]
    async fn request_below_reclaim_threshold_skips_integrity_check_and_clears_request() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        let payload = vec![0xCD; 128 * 1024];
        for id in 1..=41i64 {
            sqlx::query("INSERT INTO payloads (id, body) VALUES (?, ?)")
                .bind(id)
                .bind(&payload)
                .execute(&pool)
                .await
                .unwrap();
        }
        // One payload out of 41 freed: under 5 % of the file.
        sqlx::query("DELETE FROM payloads WHERE id = 41")
            .execute(&pool)
            .await
            .unwrap();
        request_compaction(&pool).await;
        corrupt_behind_quick_check(&pool).await;
        pool.close().await;
        let pool = open_pool(tmp.path()).await;
        assert!(free_pages(&pool).await > 0);
        assert!(db::run_quick_check(&pool).await.is_err());

        assert_eq!(run_if_requested(&pool, tmp.path()).await.unwrap(), 0);

        assert_eq!(requested(&pool).await.as_deref(), Some("0"));
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::None);
        assert!(free_pages(&pool).await > 0, "nothing was rewritten");
    }

    #[tokio::test]
    async fn a_legacy_database_is_converted_once_by_its_startup_vacuum() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.db");
        let legacy = file_pool(&path).await;
        seed_fragmented_payloads(&legacy).await;
        request_compaction(&legacy).await;
        legacy.close().await;
        // Production reopens it with the WAL write pool: opening alone must
        // not convert a database that already has tables.
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::None);

        assert!(run_if_requested(&pool, &path).await.unwrap() > 0);
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::Incremental);
        assert_eq!(free_pages(&pool).await, 0);
        assert_eq!(requested(&pool).await.as_deref(), Some("0"));

        // Pages freed afterwards belong to the background pass: a request
        // left over from an older version does not rewrite the file again.
        sqlx::query("DELETE FROM payloads WHERE id = 21")
            .execute(&pool)
            .await
            .unwrap();
        let free_after_delete = free_pages(&pool).await;
        assert!(free_after_delete > 0);
        request_compaction(&pool).await;

        assert_eq!(run_if_requested(&pool, &path).await.unwrap(), 0);
        assert_eq!(free_pages(&pool).await, free_after_delete);
        assert_eq!(requested(&pool).await.as_deref(), Some("0"));
        pool.close().await;
    }

    #[tokio::test]
    async fn an_incremental_database_never_vacuums_at_startup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("incremental.db");
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             CREATE TABLE payloads (id INTEGER PRIMARY KEY, body BLOB NOT NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        seed_fragmented_payloads(&pool).await;
        request_compaction(&pool).await;
        let free_before = free_pages(&pool).await;
        assert!(free_before > 0);

        assert_eq!(run_if_requested(&pool, &path).await.unwrap(), 0);

        assert_eq!(free_pages(&pool).await, free_before);
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::Incremental);
        assert_eq!(requested(&pool).await.as_deref(), Some("0"));
        pool.close().await;
    }

    async fn sqlite_schema(pool: &SqlitePool) -> Vec<(String, String, String)> {
        sqlx::query_as(
            "SELECT type, name, sql FROM sqlite_schema \
             WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .fetch_all(pool)
        .await
        .unwrap()
    }

    /// SQLite may report an error, a full disk for one, after committing the
    /// conversion: the database is checked whatever the `VACUUM` returned,
    /// and verification stays pending for the next launch.
    #[tokio::test]
    async fn a_failed_vacuum_is_still_followed_by_the_integrity_check() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        let payload = seed_fragmented_payloads(&pool).await;
        request_compaction(&pool).await;
        test_hooks::CHECKS.set(0);
        test_hooks::FAIL_VACUUM.set(true);

        let error = run_if_requested(&pool, tmp.path()).await.unwrap_err();
        test_hooks::FAIL_VACUUM.set(false);

        assert!(
            matches!(error, DatabaseCompactionError::Operational(_)),
            "{error}"
        );
        assert_eq!(test_hooks::CHECKS.get(), 2, "checked before and after");
        assert_eq!(
            requested(&pool).await.as_deref(),
            Some(state::DATABASE_COMPACTION_VERIFY_PENDING)
        );
        assert_eq!(auto_vacuum(&pool).await, AutoVacuum::None);
        let bodies = sqlx::query_scalar::<_, Vec<u8>>("SELECT body FROM payloads")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(bodies, vec![payload; 4]);
    }

    /// A request that cannot be read may hide a pending verification: the
    /// database is checked instead of opened unchecked.
    #[tokio::test]
    async fn an_unreadable_request_still_refuses_a_corrupt_database() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        corrupt_behind_quick_check(&pool).await;
        // Reading it fails at run time with an integer overflow.
        sqlx::raw_sql(
            "DROP TABLE maintenance_state; \
             CREATE VIEW maintenance_state (key, value) AS \
             SELECT 'database_compaction_requested', abs(-9223372036854775807 - 1);",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;
        let pool = open_pool(tmp.path()).await;

        let error = run_if_requested(&pool, tmp.path()).await.unwrap_err();

        assert!(
            matches!(error, DatabaseCompactionError::Integrity(_)),
            "{error}"
        );
    }

    /// When the check a pending verification requires cannot even run, the
    /// database stays unverified: startup must stop, not continue.
    #[tokio::test]
    async fn a_required_check_that_cannot_run_refuses_startup() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        pool.close().await;

        let error = run_if_requested(&pool, tmp.path()).await.unwrap_err();

        assert!(
            matches!(
                error,
                DatabaseCompactionError::Integrity(QuickCheckError::Query(_))
            ),
            "{error}"
        );
    }

    /// Startup checks before migrations, on databases that may not have the
    /// maintenance table yet.
    #[tokio::test]
    async fn the_early_check_runs_only_for_a_pending_verification() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = open_pool(tmp.path()).await;
        test_hooks::CHECKS.set(0);

        verify_if_pending(&pool).await.unwrap();
        assert_eq!(test_hooks::CHECKS.get(), 0, "no maintenance table yet");

        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now')));",
        )
        .execute(&pool)
        .await
        .unwrap();
        request_compaction(&pool).await;
        verify_if_pending(&pool).await.unwrap();
        assert_eq!(test_hooks::CHECKS.get(), 0, "a plain request waits");

        state::set(
            &pool,
            state::DATABASE_COMPACTION_REQUESTED,
            state::DATABASE_COMPACTION_VERIFY_PENDING,
        )
        .await;
        verify_if_pending(&pool).await.unwrap();
        assert_eq!(test_hooks::CHECKS.get(), 1);
        assert_eq!(requested(&pool).await.as_deref(), Some("1"));

        state::set(
            &pool,
            state::DATABASE_COMPACTION_REQUESTED,
            state::DATABASE_COMPACTION_VERIFY_PENDING,
        )
        .await;
        corrupt_behind_quick_check(&pool).await;
        pool.close().await;
        let pool = open_pool(tmp.path()).await;
        let error = verify_if_pending(&pool).await.unwrap_err();
        assert!(
            matches!(error, DatabaseCompactionError::Integrity(_)),
            "{error}"
        );
        assert_eq!(
            requested(&pool).await.as_deref(),
            Some(state::DATABASE_COMPACTION_VERIFY_PENDING)
        );
    }

    #[test]
    fn an_incomplete_or_failed_checkpoint_is_reported() {
        assert_eq!(checkpoint_problem(Ok((0, 10, 10))), None);
        assert_eq!(checkpoint_problem(Ok((0, -1, -1))), None, "not in WAL mode");
        assert!(checkpoint_problem(Ok((1, 10, 10))).is_some());
        assert!(checkpoint_problem(Ok((0, 10, 4))).is_some());
        assert!(checkpoint_problem(Err(sqlx::Error::PoolTimedOut)).is_some());
    }

    #[tokio::test]
    async fn does_nothing_without_an_explicit_request() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;

        assert_eq!(run_if_requested(&pool, tmp.path()).await.unwrap(), 0);
    }

    #[tokio::test]
    async fn waits_for_initial_optimization_before_vacuuming() {
        let tmp = tempfile::NamedTempFile::new().unwrap();
        let pool = file_pool(tmp.path()).await;
        seed_fragmented_payloads(&pool).await;
        state::set(&pool, state::DATABASE_COMPACTION_REQUESTED, "1").await;
        let before = std::fs::metadata(tmp.path()).unwrap().len();

        assert_eq!(run_if_requested(&pool, tmp.path()).await.unwrap(), 0);
        assert_eq!(std::fs::metadata(tmp.path()).unwrap().len(), before);
        assert_eq!(
            state::get(&pool, state::DATABASE_COMPACTION_REQUESTED)
                .await
                .as_deref(),
            Some("1"),
            "the pending compaction must survive until the backfill finishes"
        );

        state::set(&pool, state::INITIAL_OPTIMIZATION_COMPLETED, "1").await;
        assert!(run_if_requested(&pool, tmp.path()).await.unwrap() > 0);
    }
}
