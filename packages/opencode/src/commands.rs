//! Slash-command snapshot store + on-demand ACP refresh probe for
//! OpenCode.
//!
//! Two cooperating paths populate the per-cwd snapshot the synchronous
//! WS `commands.get` request reads back:
//!
//! 1. **Live ACP push** — every `opencode acp` session pushes its full
//!    catalog (built-ins + project-local) on creation and on every
//!    change as `session/update` notifications whose `sessionUpdate`
//!    is `available_commands_update`. `OpenCodeAcpAdapter::
//!    record_available_commands` mirrors each push into the snapshot.
//!
//! 2. **On-demand ephemeral probe** — when the FE opens a conversation,
//!    `OpenCodeAdapter::refresh_runtime_slash_commands` spawns a
//!    one-shot `opencode acp` subprocess, runs the
//!    `initialize` / `session/new` handshake, waits for the agent's
//!    first `available_commands_update`, snapshots, removes the session it
//!    opened ([`probe`]; OpenCode 2.x has no way to, so there each probe
//!    leaves an empty session behind), and shuts down.
//!    Multiple concurrent refreshes for the same cwd are coalesced
//!    via single-flight so rapid `/` toggles share one probe. The probe
//!    is skipped while the snapshot is current ([`snapshots`]): a live
//!    session feeds it, or it is younger than its TTL.
//!
//! The FE consumes both: it calls `commands.get` for an instant
//! cached read (with `refreshing: true`), and the WS bridge later
//! pushes a `commands.updated` envelope when the probe (or a live
//! session's ACP push) produces fresh data.

mod probe;
pub(crate) mod snapshots;

#[cfg(test)]
use self::snapshots::LiveCommandCatalog;
use self::snapshots::{record_snapshot, store};
use cadencr_agent_api::adapter::{RuntimeError, RuntimeSlashCommand};
use cadencr_agent_api::singleflight::Singleflight;
use std::sync::LazyLock;

/// Read the latest snapshot for `cwd`. Returns an empty list when no
/// ACP session has yet pushed a catalog for this cwd in this process.
pub(crate) async fn runtime_slash_commands(
    cwd: &str,
) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    Ok(store().get(cwd).await)
}

#[cfg(test)]
pub(crate) async fn reset_for_test() {
    store().clear().await;
    snapshots::reset();
}

type ProbeResult = Result<Vec<RuntimeSlashCommand>, String>;
static INFLIGHT: LazyLock<Singleflight<String, ProbeResult>> = LazyLock::new(Singleflight::new);

/// The per-cwd slash-command catalog: the snapshot while it is current
/// (`snapshots`), otherwise a re-resolve by spawning a short-lived
/// `opencode acp` subprocess, running the handshake, and capturing the
/// first `available_commands_update` push. Updates the snapshot on success.
///
/// Single-flighted per cwd: rapid `/` toggles from the FE share one
/// probe. Errors are logged + returned to the caller; the snapshot is
/// left unchanged so the FE keeps showing the last known catalog.
pub(crate) async fn refresh_via_acp(cwd: &str) -> Result<Vec<RuntimeSlashCommand>, RuntimeError> {
    refresh_with(cwd, || probe::run_probe(cwd)).await
}

async fn current_snapshot(cwd: &str) -> Option<Vec<RuntimeSlashCommand>> {
    if !snapshots::is_current(cwd) {
        return None;
    }
    // Eviction can leave the freshness marker without its snapshot.
    let commands = store().get(cwd).await;
    (!commands.is_empty()).then_some(commands)
}

async fn refresh_with<F>(
    cwd: &str,
    probe: impl Fn() -> F,
) -> Result<Vec<RuntimeSlashCommand>, RuntimeError>
where
    F: std::future::Future<Output = Result<Vec<RuntimeSlashCommand>, RuntimeError>>,
{
    // A live session may have published commands while an older probe is still running.
    if let Some(commands) = current_snapshot(cwd).await {
        return Ok(commands);
    }
    INFLIGHT
        .run(cwd.to_owned(), || async {
            // Recheck on election, including after a cancelled leader.
            if let Some(commands) = current_snapshot(cwd).await {
                return Ok(commands);
            }
            let commands = probe().await.map_err(|error| error.to_string())?;
            // A waiter may read the store as soon as the refresh completes.
            record_snapshot(cwd, commands.clone()).await;
            Ok(commands)
        })
        .await
        .map_err(RuntimeError::new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_agent_api::adapter::RuntimeSlashCommandKind;

    /// Tests share the process-global snapshot map; serialize them.
    static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn cmd(name: &str) -> RuntimeSlashCommand {
        RuntimeSlashCommand {
            name: name.to_string(),
            description: Some(format!("desc for {name}")),
            kind: RuntimeSlashCommandKind::Command,
        }
    }

    #[tokio::test]
    async fn cold_lookup_returns_empty_list() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        let result = runtime_slash_commands("/cold").await.expect("ok");
        assert!(result.is_empty());
    }

    #[tokio::test]
    async fn record_then_lookup_returns_latest_snapshot() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        record_snapshot("/repo", vec![cmd("compact"), cmd("help")]).await;
        let result = runtime_slash_commands("/repo").await.expect("ok");
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].name, "compact");
        assert_eq!(result[1].name, "help");
        reset_for_test().await;
    }

    #[tokio::test]
    async fn second_record_replaces_prior_snapshot() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        record_snapshot("/repo", vec![cmd("first")]).await;
        record_snapshot("/repo", vec![cmd("second"), cmd("third")]).await;
        let result = runtime_slash_commands("/repo").await.expect("ok");
        assert_eq!(result.len(), 2);
        assert_eq!(result[0].name, "second");
        reset_for_test().await;
    }

    #[tokio::test]
    async fn a_current_snapshot_answers_a_refresh_without_a_probe() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        // `/nonexistent-probe-cwd` would fail a real probe: the answer
        // must come from the snapshot.
        let cwd = "/nonexistent-probe-cwd";
        let live = LiveCommandCatalog::default();
        live.record(std::path::Path::new(cwd), vec![cmd("live")])
            .await;
        let refreshed = refresh_via_acp(cwd).await.expect("snapshot answers");
        assert_eq!(refreshed[0].name, "live");
        drop(live);
        reset_for_test().await;
    }

    #[tokio::test]
    async fn a_live_update_answers_before_an_older_probe_fails() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        let cwd = "/live-during-probe";
        let release = tokio::sync::Notify::new();
        let mut probe = Box::pin(refresh_with(cwd, || async {
            release.notified().await;
            Err(RuntimeError::new("probe failed"))
        }));
        assert!(futures::poll!(&mut probe).is_pending());

        let live = LiveCommandCatalog::default();
        live.record(std::path::Path::new(cwd), vec![cmd("live")])
            .await;
        let mut refresh = Box::pin(refresh_with(cwd, || async { panic!("duplicate probe") }));
        let answer = futures::poll!(&mut refresh);

        release.notify_one();
        assert_eq!(probe.await.unwrap_err().to_string(), "probe failed");
        let std::task::Poll::Ready(result) = answer else {
            panic!("refresh waited for the probe despite a live command update");
        };
        assert_eq!(result.unwrap()[0].name, "live");
        assert_eq!(runtime_slash_commands(cwd).await.unwrap()[0].name, "live");
        drop(live);
        reset_for_test().await;
    }

    #[tokio::test]
    async fn an_emptied_snapshot_is_probed_again() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        let cwd = "/emptied-snapshot";
        // As the shared store leaves a folder it evicted: recorded, empty.
        record_snapshot(cwd, Vec::new()).await;
        let refreshed = refresh_with(cwd, || async { Ok(vec![cmd("probed")]) })
            .await
            .unwrap();
        assert_eq!(refreshed[0].name, "probed");
        reset_for_test().await;
    }

    #[tokio::test]
    async fn snapshots_are_per_cwd() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        record_snapshot("/a", vec![cmd("alpha")]).await;
        record_snapshot("/b", vec![cmd("bravo")]).await;
        let a = runtime_slash_commands("/a").await.expect("ok");
        let b = runtime_slash_commands("/b").await.expect("ok");
        assert_eq!(a[0].name, "alpha");
        assert_eq!(b[0].name, "bravo");
        reset_for_test().await;
    }

    #[tokio::test]
    async fn concurrent_refreshes_share_a_probe_and_see_its_snapshot() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        let cwd = "/coalesce";
        let release = tokio::sync::Notify::new();
        let mut leader = Box::pin(refresh_with(cwd, || async {
            release.notified().await;
            Ok(vec![cmd("shared")])
        }));
        let mut waiter = Box::pin(refresh_with(cwd, || async { panic!("duplicate probe") }));
        assert!(futures::poll!(&mut leader).is_pending());
        assert!(futures::poll!(&mut waiter).is_pending());
        release.notify_one();
        assert_eq!(leader.await.unwrap()[0].name, "shared");
        assert_eq!(waiter.await.unwrap()[0].name, "shared");
        assert_eq!(runtime_slash_commands(cwd).await.unwrap()[0].name, "shared");
        reset_for_test().await;
    }

    #[tokio::test]
    async fn cancelling_a_probe_allows_a_waiter_to_refresh() {
        let _guard = TEST_LOCK.lock().await;
        reset_for_test().await;
        let cwd = "/cancel";
        let mut leader = Box::pin(refresh_with(cwd, std::future::pending));
        let mut waiter = Box::pin(refresh_with(cwd, || async { Ok(vec![cmd("retried")]) }));
        assert!(futures::poll!(&mut leader).is_pending());
        assert!(futures::poll!(&mut waiter).is_pending());
        drop(leader);
        let retried = tokio::time::timeout(std::time::Duration::from_secs(5), waiter)
            .await
            .unwrap();
        assert_eq!(retried.unwrap()[0].name, "retried");
        reset_for_test().await;
    }
}
