//! Process trees owned by interactive provider launches. Provider protocol
//! close ends the transport; only the OS observer can confirm the work stopped.

use std::path::Path;

#[cfg(any(target_os = "macos", target_os = "linux"))]
mod journal;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod owned;

#[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
pub(crate) use journal::test_support;

pub(crate) async fn recover(database: &Path, database_key: &str) -> anyhow::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return owned::recover(database, database_key).await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (database, database_key);
        Ok(())
    }
}

pub(crate) async fn reap_for_quit(database: &Path, database_key: &str) -> anyhow::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return journal::Journal::reap_for_quit(
        database,
        database_key,
        crate::shared::process_table::BootIdentity::current(),
    )
    .await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (database, database_key);
        anyhow::bail!("Could not verify agent process shutdown on this platform")
    }
}

pub(crate) fn owns(pid: u32) -> bool {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return owned::owns(pid);
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        false
    }
}

pub fn new() -> Option<cli_discovery::ChildSession> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        owned::new_session()
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        None
    }
}

pub fn for_runtime(
    config: &super::adapter::RuntimeSpawnConfig,
) -> Option<cli_discovery::ChildSession> {
    config.purpose.is_none().then(new).flatten()
}

pub(crate) fn retry_failed_drains() {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    owned::retry_failed_drains();
}

pub(crate) async fn confirm_stopped() -> anyhow::Result<()> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return owned::confirm_stopped().await;
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    Ok(())
}

pub(super) fn session_anchor(pid: u32) -> Option<i32> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    return owned::anchor_of(pid);
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        None
    }
}
