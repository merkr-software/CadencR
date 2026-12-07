//! Open, migrate and prepare the database before anything else touches it.

use std::path::Path;

use anyhow::Context as _;

use crate::config::Config;
use crate::domain::maintenance::database_compaction::{self, DatabaseCompactionError};
use crate::shared::db::QuickCheckError;
use crate::{dev_clone, dev_env, domain, shared};

pub(super) struct Pools {
    pub read: sqlx::SqlitePool,
    pub write: sqlx::SqlitePool,
}

pub(super) async fn prepare(config: &Config, db_path: &str) -> anyhow::Result<Pools> {
    // `run_server` pinned the data roots. The user's login shell (hundreds of
    // milliseconds with a heavy rc file) runs beside the SQLite work below,
    // which spawns nothing and reads no variable the shell sets. Its env is
    // merged before the usage import, which reads `CLAUDE_CONFIG_DIR` and
    // `CODEX_HOME`, and before any git, agent or PTY subprocess spawns.
    let login_env = tokio::spawn(shared::login_env::capture_login_shell());
    let write_pool = match open_and_migrate(config, db_path).await {
        Ok(pool) => pool,
        Err(error) => {
            login_env.abort();
            return Err(error);
        }
    };
    let capture = login_env
        .await
        .context("the login-shell env capture panicked")?;
    shared::login_env::apply_login_shell(capture).await;
    domain::usage_stats::history_import::run_once(&write_pool).await;
    let read_pool = shared::db::create_read_pool(db_path).await?;
    Ok(Pools {
        read: read_pool,
        write: write_pool,
    })
}

/// Open the write pool and bring the database to the current schema: SQLite
/// work only, so it may overlap the login-shell capture.
async fn open_and_migrate(config: &Config, db_path: &str) -> anyhow::Result<sqlx::SqlitePool> {
    let write_pool = shared::db::create_write_pool(db_path).await?;
    // A conversion never verified is checked before the pre-migration backup
    // can replace an earlier good snapshot, and before anything writes.
    refuse_unverified(database_compaction::verify_if_pending(&write_pool).await)?;
    shared::migrate::run_migrations(&shared::migrate::MigrationContext {
        pool: &write_pool,
        db_path: dev_env::migration_backup_path(Path::new(db_path)),
        app_version: config.app_version.as_deref(),
    })
    .await?;
    // A fresh worktree clone first forgets the main checkout's live
    // agents, turns, schedules and queues, before recovery reads them.
    dev_clone::adopt_database(&write_pool, Path::new(db_path)).await?;
    prepare_blob_dir(db_path);
    compact_if_requested(&write_pool, db_path).await?;
    Ok(write_pool)
}

/// The one-time image backfill needs its destination before it can run.
/// Production uses `~/.cadencr/blobs`; an ad-hoc/dev database gets an
/// isolated directory named after that exact database.
fn prepare_blob_dir(db_path: &str) {
    let blob_dir = domain::blobs::dir::derive_from_db_path(db_path);
    if let Err(error) = domain::blobs::store::ensure_root(&blob_dir) {
        // Blob writes repeat the durable-directory check and fail open:
        // inline content stays in SQLite if storage is unavailable.
        tracing::warn!(dir = %blob_dir.display(), "failed to prepare blob dir: {error}");
    }
    domain::blobs::dir::init(blob_dir);
}

/// Reclaim pages requested by a completed background maintenance pass. An
/// incomplete initial optimization keeps the request set for a later startup
/// instead of delaying this one.
async fn compact_if_requested(write_pool: &sqlx::SqlitePool, db_path: &str) -> anyhow::Result<()> {
    refuse_unverified(
        database_compaction::run_if_requested(write_pool, Path::new(db_path))
            .await
            .map(|_| ()),
    )
}

/// Stop startup on an integrity failure; continue past an operational one.
fn refuse_unverified(result: Result<(), DatabaseCompactionError>) -> anyhow::Result<()> {
    match result {
        Ok(()) => Ok(()),
        Err(DatabaseCompactionError::Integrity(error @ QuickCheckError::Corrupt(_))) => Err(anyhow::Error::new(error).context(
            "Database integrity verification failed. Cadencr stopped before accepting new writes. Restore a recent safety backup or contact support.",
        )),
        Err(DatabaseCompactionError::Integrity(error @ QuickCheckError::Query(_))) => Err(anyhow::Error::new(error).context(
            "Cadencr could not verify the database after compacting it, so it stopped before accepting new writes. Quit anything else using the database and relaunch; if this persists, restore a recent safety backup or contact support.",
        )),
        Err(DatabaseCompactionError::Operational(error)) => {
            // Compaction is an optimization, never a startup dependency. A
            // VACUUM that failed and passed its check leaves the database
            // usable, and verification pending so a later launch checks it
            // again before it retries.
            tracing::warn!("database compaction skipped: {error}");
            Ok(())
        }
    }
}
