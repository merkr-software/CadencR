//! Verify an accepted quit without starting the service. The quit slot stays
//! pending for normal startup to capture the interrupted conversations.

use std::future::Future;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use uuid::Uuid;

use super::{current_path, database_key, read_epoch, recovery_directory, slot, write_private};
#[cfg(any(target_os = "macos", target_os = "linux", test))]
use super::{DesktopQuitJournal, Phase};
use crate::shared::secure_fs;
use crate::startup_lock::{acquire_db_lock, DbLockGuard, StartupLockError};

pub(crate) async fn finish_cold_quit<F>(
    database: &Path,
    epoch: Uuid,
    reap: impl FnOnce(PathBuf, String) -> F,
) -> Result<()>
where
    F: Future<Output = Result<()>>,
{
    let database = database.to_owned();
    let Some(quit) =
        tokio::task::spawn_blocking(move || PendingQuit::begin(&database, epoch)).await??
    else {
        return Ok(());
    };
    reap(quit.lock.database().to_owned(), quit.database_key.clone()).await?;
    tokio::task::spawn_blocking(move || quit.confirm(epoch)).await?
}

struct PendingQuit {
    lock: DbLockGuard,
    database_key: String,
    receipt: PathBuf,
}

impl PendingQuit {
    fn begin(database: &Path, epoch: Uuid) -> Result<Option<Self>> {
        let database = std::fs::canonicalize(database)
            .context("could not locate the crashed service's database")?;
        let key = database_key(&database)?;
        let directory = recovery_directory(&database)?;
        let receipt = receipt_path(&directory, &key, epoch);
        // A racing startup may already have drained this exact epoch. A
        // receipt can acknowledge it without taking the new service's lock.
        if read_epoch(&receipt)? == Some(epoch) {
            return Ok(None);
        }

        let lock = match acquire_db_lock(&database) {
            Err(StartupLockError::WouldBlock { .. }) if read_epoch(&receipt)? == Some(epoch) => {
                return Ok(None);
            }
            result => result.context("could not lock the crashed service's database")?,
        };
        ensure_database_identity(lock.database(), &key)?;
        if read_epoch(&receipt)? == Some(epoch) {
            return Ok(None);
        }
        anyhow::ensure!(read_epoch(&current_path(&directory, &key))? == Some(epoch), "the interrupted desktop service is already being replaced. Try quitting again after recovery completes");
        secure_fs::open_owner_only_read(&slot(&directory, epoch, "quit"))
            .context("the interrupted service has no confirmed quit decision")?;
        Ok(Some(Self {
            lock,
            database_key: key,
            receipt,
        }))
    }

    fn confirm(self, epoch: Uuid) -> Result<()> {
        ensure_database_identity(self.lock.database(), &self.database_key)?;
        write_private(&self.receipt, &epoch.to_string())
    }
}

#[cfg(any(target_os = "macos", target_os = "linux", test))]
impl DesktopQuitJournal {
    /// Record the OS observation before startup consumes the accepted quit.
    pub(crate) async fn confirm_processes_stopped(&self, database: &Path) -> Result<()> {
        if let Some((epoch, Phase::Quit)) = self.previous {
            let receipt = receipt_path(&self.directory, &self.database_key, epoch);
            let key = self.database_key.clone();
            let database = database.to_owned();
            tokio::task::spawn_blocking(move || {
                ensure_database_identity(&database, &key)?;
                // Claiming the quit already synced this directory, including
                // any receipt left by a previous cleanup.
                if read_epoch(&receipt)? != Some(epoch) {
                    write_private(&receipt, &epoch.to_string())?;
                }
                Ok::<(), anyhow::Error>(())
            })
            .await??;
        }
        Ok(())
    }
}

fn ensure_database_identity(database: &Path, key: &str) -> Result<()> {
    anyhow::ensure!(
        database_key(database)? == key,
        "the database was replaced during quit cleanup"
    );
    Ok(())
}

fn receipt_path(directory: &Path, database_key: &str, epoch: Uuid) -> PathBuf {
    // Retain each completed cold quit while it may still be awaiting an
    // acknowledgement from its desktop, even across later successful quits.
    directory.join(format!("{database_key}.{epoch}.stopped"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    async fn arm() -> (tempfile::TempDir, PathBuf, Uuid) {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("database");
        fs::create_dir(&directory).unwrap();
        let database = directory.join("work.db");
        fs::write(&database, b"placeholder").unwrap();
        let database = fs::canonicalize(database).unwrap();
        let epoch = Uuid::new_v4();
        let _lock = acquire_db_lock(&database).unwrap();
        DesktopQuitJournal::claim(&database, Some(epoch))
            .await
            .unwrap()
            .advance()
            .await
            .unwrap();
        (root, database, epoch)
    }

    #[tokio::test]
    async fn a_startup_that_won_the_quit_race_can_certify_only_the_epoch_it_drained() {
        let (_root, database, old) = arm().await;
        let directory = recovery_directory(&database).unwrap();
        fs::rename(
            slot(&directory, old, "armed"),
            slot(&directory, old, "quit"),
        )
        .unwrap();
        let lock = acquire_db_lock(&database).unwrap();
        let next = Uuid::new_v4();
        let startup = DesktopQuitJournal::claim(&database, Some(next))
            .await
            .unwrap();
        assert!(startup.stops_interrupted_work());
        let cleanup = || {
            finish_cold_quit(&database, old, |_, _| async {
                panic!("racing cleanup cannot drain new work")
            })
        };
        let error = cleanup().await.unwrap_err();
        assert!(format!("{error:#}").contains("another Cadencr service instance"));
        assert!(slot(&directory, old, "quit").is_file());

        startup.confirm_processes_stopped(&database).await.unwrap();
        startup.advance().await.unwrap();
        assert!(!slot(&directory, old, "quit").exists());
        cleanup().await.unwrap();

        fs::rename(
            slot(&directory, next, "armed"),
            slot(&directory, next, "quit"),
        )
        .unwrap();
        let later_startup = DesktopQuitJournal::claim(&database, Some(Uuid::new_v4()))
            .await
            .unwrap();
        later_startup
            .confirm_processes_stopped(&database)
            .await
            .unwrap();
        later_startup.advance().await.unwrap();
        cleanup().await.unwrap();

        drop(lock);
        let error = finish_cold_quit(&database, Uuid::new_v4(), |_, _| async {
            panic!("unexpected drain")
        })
        .await
        .unwrap_err();
        assert!(error.to_string().contains("being replaced"));
    }

    #[tokio::test]
    async fn cleanup_cannot_convert_a_crash_only_recovery_to_a_quit() {
        let (_root, database, epoch) = arm().await;
        {
            let _lock = acquire_db_lock(&database).unwrap();
            let startup = DesktopQuitJournal::claim(&database, None).await.unwrap();
            assert!(!startup.stops_interrupted_work());
            startup.confirm_processes_stopped(&database).await.unwrap();
        }
        let error = finish_cold_quit(&database, epoch, |_, _| async {
            panic!("unexpected drain")
        })
        .await
        .unwrap_err();
        assert!(error.to_string().contains("no confirmed quit decision"));
        assert!(slot(&recovery_directory(&database).unwrap(), epoch, "recovering").is_file());
    }

    #[tokio::test]
    async fn a_replacement_database_cannot_be_certified_using_its_predecessors_quit() {
        let (_root, database, epoch) = arm().await;
        let original_key = database_key(&database).unwrap();
        let directory = recovery_directory(&database).unwrap();
        let quit = slot(&directory, epoch, "quit");
        fs::rename(slot(&directory, epoch, "armed"), &quit).unwrap();

        let error = finish_cold_quit(&database, epoch, |locked_database, key| {
            assert_eq!(key, original_key);
            async move {
                fs::rename(&locked_database, locked_database.with_extension("previous")).unwrap();
                fs::write(&locked_database, b"replacement").unwrap();
                Ok(())
            }
        })
        .await
        .unwrap_err();
        assert!(error.to_string().contains("database was replaced"));
        assert!(quit.is_file());
        assert!(!receipt_path(&directory, &original_key, epoch).exists());
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[tokio::test]
    async fn cold_quit_stops_both_reparented_runs_without_reopening_the_app() {
        use crate::domain::agents::process_sessions::test_support::{
            await_counter, write_launcher, CrashedService, WORKERS,
        };
        use crate::shared::atomic_file::write_atomic_private;
        use crate::shared::process_table::{owned_process_is_live, BootIdentity};
        use std::time::Duration;
        use tokio::process::Command;

        let root = tempfile::tempdir().unwrap();
        let database = root.path().join("database/work.db");
        fs::create_dir(database.parent().unwrap()).unwrap();
        fs::File::create(&database).unwrap();
        let database = fs::canonicalize(database).unwrap();
        let boot = BootIdentity::fixture();
        let original_service = acquire_db_lock(&database).unwrap();
        let epoch = Uuid::new_v4();
        DesktopQuitJournal::claim(&database, Some(epoch))
            .await
            .unwrap()
            .advance()
            .await
            .unwrap();
        let key = database_key(&database).unwrap();
        let journal = CrashedService::new(&database, &key, boot.clone()).unwrap();
        let launcher = root.path().join("fixture-launcher");
        write_launcher(&launcher);
        let foreground = journal
            .orphan_run(&root.path().join("foreground"), &launcher)
            .await;
        let background = journal
            .orphan_run(&root.path().join("background"), &launcher)
            .await;
        let mut witness = Command::new("python3")
            .args(["-c", WORKERS])
            .arg(root.path())
            .arg("witness")
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let witness_pid = witness.id().unwrap();
        let witness_count = root.path().join("witness");
        await_counter(&witness_count, 1).await;
        drop(original_service);

        let slots = root.path().join("desktop-recovery");
        let quit = slots.join(format!("{epoch}.quit"));
        fs::rename(slots.join(format!("{epoch}.armed")), &quit).unwrap();
        let stale_id = Uuid::new_v4();
        let stale_path = journal.record_path(stale_id);
        write_atomic_private(&stale_path, &foreground.proof).unwrap();
        CrashedService::new(&database, &key, BootIdentity::fixture())
            .unwrap()
            .finish(stale_id)
            .await
            .unwrap();
        assert!(!stale_path.exists());

        let mut wrong: serde_json::Value = serde_json::from_str(&foreground.proof).unwrap();
        wrong["anchor"]["generation"] = serde_json::json!("other generation");
        write_atomic_private(&foreground.record, &wrong.to_string()).unwrap();
        let clean = || {
            finish_cold_quit(&database, epoch, |locked_database, key| {
                let boot = boot.clone();
                async move {
                    assert!(acquire_db_lock(&locked_database).is_err());
                    CrashedService::reap_for_quit(&locked_database, &key, boot).await
                }
            })
        };
        let refusal = clean().await.unwrap_err();
        assert!(refusal.to_string().contains("cannot verify ownership"));
        assert!(quit.is_file() && foreground.record.is_file());
        await_counter(
            &foreground.directory.join("owned"),
            foreground.writes_before_quit + 2,
        )
        .await;

        write_atomic_private(&foreground.record, &foreground.proof).unwrap();
        clean().await.unwrap();
        // This is the successful quit acknowledgement. No service is started
        // to dispatch or stop work after this point.
        let runs = [foreground, background];
        let mut settled = Vec::new();
        for run in &runs {
            assert!(!run.record.exists());
            assert!(!owned_process_is_live(run.worker, run.sid).unwrap());
            assert!(!owned_process_is_live(run.anchor, run.sid).unwrap());
            let owned = run.directory.join("owned");
            let detached = run.directory.join("detached");
            settled.push((
                fs::read(&owned).unwrap(),
                await_counter(&detached, 1).await.len(),
            ));
        }
        assert!(
            quit.is_file(),
            "normal startup must still consume the quit later"
        );
        let witness_ticks = await_counter(&witness_count, 1).await.len();
        await_counter(&witness_count, witness_ticks + 4).await;
        for (run, (owned, detached_ticks)) in runs.iter().zip(settled) {
            await_counter(&run.directory.join("detached"), detached_ticks + 4).await;
            assert_eq!(fs::read(run.directory.join("owned")).unwrap(), owned);
            assert!(owned_process_is_live(run.detached, run.detached).unwrap());
            fs::File::create(run.directory.join("finish")).unwrap();
        }
        assert!(owned_process_is_live(witness_pid, witness_pid).unwrap());
        fs::File::create(root.path().join("finish")).unwrap();
        assert!(witness.wait().await.unwrap().success());
        tokio::time::timeout(Duration::from_secs(2), async {
            for run in &runs {
                while owned_process_is_live(run.detached, run.detached).unwrap() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            }
        })
        .await
        .unwrap();
    }
}
