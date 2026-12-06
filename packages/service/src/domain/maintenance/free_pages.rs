//! SQLite free-page accounting and reclamation.
//!
//! Deleting or shortening rows moves pages to SQLite's freelist; the file
//! keeps its size until those pages go back to the filesystem. How they go
//! back depends on the database's `auto_vacuum` mode:
//!
//! - `INCREMENTAL`: new databases start in this mode, and older ones switch to
//!   it during their next startup `VACUUM`. Background maintenance returns free
//!   pages with `PRAGMA incremental_vacuum(N)` in small chunks on the write
//!   pool, pausing between chunks so live writers never wait long. Startup
//!   never rewrites these databases.
//! - `NONE`: databases created before incremental mode. Only a full `VACUUM`
//!   shrinks the file, and it cannot run while the service serves requests, so
//!   maintenance asks the next startup for one once enough space is free
//!   ([`PageStats::worth_full_vacuum`]). That `VACUUM` also converts the
//!   database to `INCREMENTAL`: it is the last full rewrite the database needs.

use std::time::Duration;

use anyhow::Context as _;
use sqlx::SqlitePool;

use super::state;

#[cfg(not(test))]
const MIN_RECLAIM_BYTES: u64 = 64 * 1024 * 1024;
#[cfg(test)]
const MIN_RECLAIM_BYTES: u64 = 1;
const MIN_RECLAIM_PERCENT: u64 = 5;

/// Pages returned per `incremental_vacuum` statement (4 MiB at 4 KiB pages).
/// On a 4.8 GB database a 1,024-page chunk held the writer about 13 ms
/// (worst 16 ms) against 45 ms for 4,096 pages, so a live write waits at most
/// about one frame behind it. A literal so the statement stays static SQL.
macro_rules! reclaim_chunk_pages {
    () => {
        1024
    };
}
pub(super) const RECLAIM_CHUNK_PAGES: u64 = reclaim_chunk_pages!();
const RECLAIM_CHUNK_SQL: &str = concat!("PRAGMA incremental_vacuum(", reclaim_chunk_pages!(), ")");

/// Gap between two chunks, so queued writes run between them: the pass keeps
/// the writer about a tenth of the time and returns 1 GB in about 30 s.
pub(super) const RECLAIM_CHUNK_PAUSE: Duration = Duration::from_millis(100);

/// The database header's `auto_vacuum` mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AutoVacuum {
    None,
    Full,
    Incremental,
}

impl AutoVacuum {
    fn from_pragma(value: u64) -> anyhow::Result<Self> {
        match value {
            0 => Ok(Self::None),
            1 => Ok(Self::Full),
            2 => Ok(Self::Incremental),
            other => Err(anyhow::anyhow!("unknown SQLite auto_vacuum mode {other}")),
        }
    }
}

/// Page statistics read from the database header (no table scan).
#[derive(Clone, Copy, Debug)]
pub(super) struct PageStats {
    pub page_size: u64,
    pub page_count: u64,
    pub free_pages: u64,
    pub auto_vacuum: AutoVacuum,
}

impl PageStats {
    pub(super) async fn read(pool: &SqlitePool) -> anyhow::Result<Self> {
        Ok(Self {
            page_size: pragma_u64(pool, "PRAGMA page_size").await?,
            page_count: pragma_u64(pool, "PRAGMA page_count").await?,
            free_pages: pragma_u64(pool, "PRAGMA freelist_count").await?,
            auto_vacuum: AutoVacuum::from_pragma(pragma_u64(pool, "PRAGMA auto_vacuum").await?)?,
        })
    }

    pub(super) fn reclaimable_bytes(self) -> u64 {
        self.page_size.saturating_mul(self.free_pages)
    }

    /// Bytes a full `VACUUM` copies: every page that is not free.
    pub(super) fn live_bytes(self) -> u64 {
        self.page_size
            .saturating_mul(self.page_count.saturating_sub(self.free_pages))
    }

    /// Whether the free space justifies rewriting the whole file. A full
    /// `VACUUM` copies every live page, so a few freed pages never pay for it.
    pub(super) fn worth_full_vacuum(self) -> bool {
        let reclaimable = self.reclaimable_bytes();
        let allocated = self.page_size.saturating_mul(self.page_count);
        reclaimable >= MIN_RECLAIM_BYTES
            && reclaimable.saturating_mul(100) / allocated.max(1) >= MIN_RECLAIM_PERCENT
    }
}

async fn pragma_u64(pool: &SqlitePool, sql: &'static str) -> anyhow::Result<u64> {
    let value = sqlx::query_scalar::<_, i64>(sql)
        .fetch_one(pool)
        .await
        .with_context(|| format!("read `{sql}`"))?;
    u64::try_from(value).context("SQLite returned a negative page statistic")
}

/// After a maintenance sweep: return free pages to the filesystem in the
/// background (`INCREMENTAL`), or ask the next startup for a `VACUUM` when
/// enough space is free (`NONE`). Returns the number of pages reclaimed now.
pub(super) async fn reclaim_after_sweep(write_pool: &SqlitePool) -> anyhow::Result<u64> {
    let stats = PageStats::read(write_pool).await?;
    match stats.auto_vacuum {
        AutoVacuum::Incremental => reclaim_incrementally(write_pool, stats.free_pages).await,
        // SQLite truncates the file at every commit in this mode.
        AutoVacuum::Full => Ok(0),
        AutoVacuum::None => {
            if stats.worth_full_vacuum() {
                // `VACUUM` cannot run while the service is serving reads and
                // writes. Request one for the next startup, where only the
                // write pool exists. This may replace "verify_pending" only
                // while the database is still legacy: the `VACUUM` did not
                // commit, the original file is intact, and that launch
                // already checked it after the attempt.
                state::set(write_pool, state::DATABASE_COMPACTION_REQUESTED, "1").await;
            }
            Ok(0)
        }
    }
}

/// Return `free_pages` pages in chunks of [`RECLAIM_CHUNK_PAGES`], pausing
/// between chunks. Pages freed while this runs wait for the next sweep, which
/// bounds the work. A final passive checkpoint lets SQLite shrink the file
/// once no reader still needs the old pages.
async fn reclaim_incrementally(write_pool: &SqlitePool, free_pages: u64) -> anyhow::Result<u64> {
    let mut remaining = free_pages;
    while remaining > 0 {
        // `execute` steps the pragma to completion; each step frees one page.
        sqlx::query(RECLAIM_CHUNK_SQL)
            .execute(write_pool)
            .await
            .context("PRAGMA incremental_vacuum failed")?;
        remaining = remaining.saturating_sub(RECLAIM_CHUNK_PAGES);
        if remaining > 0 {
            tokio::time::sleep(RECLAIM_CHUNK_PAUSE).await;
        }
    }
    if free_pages > 0 {
        sqlx::query("PRAGMA wal_checkpoint(PASSIVE)")
            .execute(write_pool)
            .await
            .context("checkpoint after incremental vacuum failed")?;
        tracing::info!(
            pages = free_pages,
            "storage maintenance: free pages returned to the filesystem"
        );
    }
    Ok(free_pages)
}

/// A pool on a database created before incremental vacuum: a plain
/// connection keeps `auto_vacuum=NONE` and the default rollback journal.
#[cfg(test)]
pub(super) async fn legacy_pool(path: &std::path::Path) -> SqlitePool {
    let options = sqlx::sqlite::SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true);
    sqlx::sqlite::SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .unwrap()
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::shared::db;

    const PAYLOAD_BYTES: usize = 128 * 1024;

    fn stats(free_pages: u64, page_count: u64) -> PageStats {
        PageStats {
            page_size: 4096,
            page_count,
            free_pages,
            auto_vacuum: AutoVacuum::None,
        }
    }

    #[test]
    fn a_full_vacuum_needs_both_the_byte_and_the_percentage_threshold() {
        assert!(!stats(0, 1000).worth_full_vacuum());
        assert!(!stats(49, 1000).worth_full_vacuum(), "4.9 % free");
        assert!(stats(50, 1000).worth_full_vacuum(), "5 % free");
        assert_eq!(stats(50, 1000).reclaimable_bytes(), 50 * 4096);
        assert_eq!(stats(50, 1000).live_bytes(), 950 * 4096);
    }

    /// Keep a paused clock from auto-advancing while SQLite works on its own
    /// thread, so only `tokio::time::advance` ends a pause.
    struct FrozenClock(tokio::task::JoinHandle<()>);

    impl Drop for FrozenClock {
        fn drop(&mut self) {
            self.0.abort();
        }
    }

    fn freeze_paused_clock() -> FrozenClock {
        FrozenClock(tokio::spawn(async {
            loop {
                tokio::task::yield_now().await;
            }
        }))
    }

    /// A database created by the production write pool, so in `INCREMENTAL`
    /// mode and WAL, with `kept` of `total` payloads left after a delete.
    async fn incremental_pool_with_free_pages(path: &Path, total: i64, kept: i64) -> SqlitePool {
        let pool = db::create_write_pool(path.to_str().unwrap()).await.unwrap();
        sqlx::raw_sql(
            "CREATE TABLE maintenance_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, \
             updated_at TEXT NOT NULL DEFAULT (datetime('now'))); \
             CREATE TABLE payloads (id INTEGER PRIMARY KEY, body BLOB NOT NULL);",
        )
        .execute(&pool)
        .await
        .unwrap();
        for id in 1..=total {
            sqlx::query("INSERT INTO payloads (id, body) VALUES (?, ?)")
                .bind(id)
                .bind(payload(id))
                .execute(&pool)
                .await
                .unwrap();
        }
        sqlx::query("DELETE FROM payloads WHERE id > ?")
            .bind(kept)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)")
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    fn payload(id: i64) -> Vec<u8> {
        vec![u8::try_from(id % 251).unwrap(); PAYLOAD_BYTES]
    }

    #[tokio::test(start_paused = true)]
    async fn background_pass_shrinks_the_file_in_paused_chunks_and_keeps_every_row() {
        let _clock = freeze_paused_clock();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("incremental.db");
        // 80 × 128 KiB written, 60 deleted: about 1,900 free pages, two chunks.
        let pool = incremental_pool_with_free_pages(&path, 80, 20).await;
        let free_before = PageStats::read(&pool).await.unwrap().free_pages;
        assert!(free_before > RECLAIM_CHUNK_PAGES);
        let size_before = std::fs::metadata(&path).unwrap().len();

        let pass = tokio::spawn({
            let pool = pool.clone();
            async move { reclaim_after_sweep(&pool).await }
        });
        // The first chunk lands, then the pass waits out its pause before the
        // next one instead of holding the writer for the whole freelist.
        let mut polls = 0;
        while PageStats::read(&pool).await.unwrap().free_pages > free_before - RECLAIM_CHUNK_PAGES {
            polls += 1;
            assert!(polls < 10_000, "the first chunk never returned its pages");
            tokio::task::yield_now().await;
        }
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
        assert!(!pass.is_finished(), "the pass must pause between chunks");
        tokio::time::advance(RECLAIM_CHUNK_PAUSE).await;
        assert_eq!(pass.await.unwrap().unwrap(), free_before);

        assert_eq!(PageStats::read(&pool).await.unwrap().free_pages, 0);
        let size_after = std::fs::metadata(&path).unwrap().len();
        assert!(
            size_after + free_before * 4096 <= size_before + 4096,
            "file must shrink by the freed pages: {size_before} -> {size_after}"
        );
        let rows = sqlx::query_as::<_, (i64, Vec<u8>)>("SELECT id, body FROM payloads ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(rows.len(), 20);
        for (id, body) in rows {
            assert_eq!(body, payload(id));
        }
        assert_eq!(
            state::get(&pool, state::DATABASE_COMPACTION_REQUESTED).await,
            None,
            "an incremental database never asks startup for a VACUUM"
        );
        db::run_quick_check(&pool).await.unwrap();
        pool.close().await;
    }
}
