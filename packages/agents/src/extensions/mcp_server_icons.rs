//! The registry icons of the servers a conversation calls, kept on disk.
//!
//! Finding them runs the provider's CLI from the project's folder (`mcp list`
//! starts every server to check its health) and asks the registry about each:
//! seconds, for a logo that rarely changes. So one listing per CLI and project
//! is kept in `<cache>/mcp-icons/servers/`. A request only ever reads it: what
//! it lacks is listed behind the answer, and `settled` tells to ask again.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Instant;

use chrono::Utc;
use tokio::sync::Semaphore;

use super::mcp_icon_listing::{read, server_key, Found, Listing, Need, RETRY_AFTER};
use super::mcp_match::icons;
use super::service::{detached, service};
use super::types::McpServerIcons;
use super::ExtensionError;
use crate::providers::provider_registry;
use crate::shared::{disk_cache, file_digest::sha256_hex};
use cadencr_base::settings_store::dir::cache_sibling_dir;

/// Listings weigh a few kB each; the oldest go first.
const BUDGET_BYTES: u64 = 4 * 1024 * 1024;

/// The listings underway, for one file each.
#[derive(Default)]
struct Run {
    running: bool,
    /// Names asked about since the current listing started.
    wanted: BTreeSet<String>,
    failed_at: Option<Instant>,
}

struct Listings {
    runs: Mutex<HashMap<PathBuf, Run>>,
    /// Counts the calls to [`forget`], and is held while a listing is written:
    /// one that started before the servers changed is not kept.
    changes: Mutex<u64>,
    /// Each listing starts every server of a CLI: one at a time.
    turn: Semaphore,
}

static LISTINGS: LazyLock<Listings> = LazyLock::new(Listings::new);

impl Listings {
    fn new() -> Self {
        Self {
            runs: Mutex::default(),
            changes: Mutex::default(),
            turn: Semaphore::new(1),
        }
    }

    fn runs(&self) -> MutexGuard<'_, HashMap<PathBuf, Run>> {
        self.runs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn changes(&self) -> u64 {
        *self.changes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// What `file` says of `key`, having `list` complete it when needed.
    async fn ask<F, Fut>(&'static self, file: PathBuf, key: String, list: F) -> McpServerIcons
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Found, ExtensionError>> + Send + 'static,
    {
        let (icons, need) = read(&file).await.map_or_else(
            || (Vec::new(), Need::Listing),
            |listing| listing.lookup(&key, Utc::now()),
        );
        let underway = need != Need::Nothing && self.start(file, key, list);
        McpServerIcons {
            settled: !(underway && need == Need::Listing),
            icons,
        }
    }

    /// Have `key` looked up by the listing underway for `file`, or by a new
    /// one. False when the last one failed too recently to try again.
    fn start<F, Fut>(&'static self, file: PathBuf, key: String, list: F) -> bool
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Found, ExtensionError>> + Send + 'static,
    {
        let mut runs = self.runs();
        let run = runs.entry(file.clone()).or_default();
        if run.failed_at.is_some_and(|at| at.elapsed() < RETRY_AFTER) {
            return false;
        }
        run.wanted.insert(key);
        if !std::mem::replace(&mut run.running, true) {
            tokio::spawn(async move {
                if let Err(error) = self.run(&file, list).await {
                    tracing::warn!(%error, "cannot list the MCP servers for their icons");
                    let mut runs = self.runs();
                    let run = runs.entry(file).or_default();
                    *run = Run {
                        failed_at: Some(Instant::now()),
                        ..Run::default()
                    };
                }
            });
        }
        true
    }

    /// List until every name asked about meanwhile has its answer: a name is
    /// only answered by a listing that started after it was asked.
    async fn run<F, Fut>(&'static self, file: &Path, list: F) -> Result<(), ExtensionError>
    where
        F: Fn() -> Fut,
        Fut: Future<Output = Result<Found, ExtensionError>> + Send + 'static,
    {
        loop {
            let _turn = self.turn.acquire().await.expect("never closed");
            let changes = self.changes();
            let previous = read(file).await;
            let mut asked = {
                let mut runs = self.runs();
                let run = runs.entry(file.to_path_buf()).or_default();
                let now = Utc::now();
                if let Some(listing) = &previous {
                    run.wanted
                        .retain(|name| listing.lookup(name, now).1 != Need::Nothing);
                }
                if run.wanted.is_empty() {
                    run.running = false;
                    return Ok(());
                }
                std::mem::take(&mut run.wanted)
            };
            // Detached so that a panic there is an error here.
            let kept = match detached(list()).await {
                Ok(found) => {
                    let listing = Listing::new(found, &asked, previous);
                    self.write(file.to_path_buf(), listing, changes).await?
                }
                Err(error) if self.changes() == changes => return Err(error),
                // Says nothing of the servers as they are now.
                Err(_) => false,
            };
            if !kept {
                let mut runs = self.runs();
                let run = runs.entry(file.to_path_buf()).or_default();
                run.wanted.append(&mut asked);
            }
        }
    }

    /// Keep `listing`; false when the servers changed since `changes`.
    async fn write(
        &'static self,
        file: PathBuf,
        listing: Listing,
        changes: u64,
    ) -> Result<bool, ExtensionError> {
        blocking(move || {
            let current = self.changes.lock().unwrap_or_else(PoisonError::into_inner);
            if *current != changes {
                return Ok(false);
            }
            disk_cache::store(&file, &serde_json::to_vec(&listing)?, BUDGET_BYTES)?;
            Ok(true)
        })
        .await
        .map_err(|error| ExtensionError::failed(format!("cannot keep the listing: {error}")))
    }

    /// Have every listing of `dir` made again before it is trusted. Its icons
    /// still show meanwhile.
    fn outdate(&self, dir: &Path) -> std::io::Result<()> {
        {
            let mut changes = self.changes.lock().unwrap_or_else(PoisonError::into_inner);
            *changes += 1;
            let entries = match std::fs::read_dir(dir) {
                Ok(entries) => entries,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            for entry in entries {
                let file = entry?.path();
                if file.extension().is_none_or(|extension| extension != "json") {
                    continue;
                }
                match serde_json::from_slice::<Listing>(&std::fs::read(&file)?) {
                    Ok(mut listing) => {
                        listing.listed_at = None;
                        disk_cache::store(&file, &serde_json::to_vec(&listing)?, BUDGET_BYTES)?;
                    }
                    Err(_) => disk_cache::remove(&file)?,
                }
            }
        }
        for run in self.runs().values_mut() {
            run.failed_at = None;
        }
        Ok(())
    }
}

/// The registry icons of the server `server_name` that `provider_id`'s CLI
/// runs in the project, project config included.
pub async fn server_icons(
    provider_id: &str,
    project_path: &str,
    server_name: &str,
) -> McpServerIcons {
    let key = server_key(server_name);
    let lists_servers = provider_registry()
        .iter()
        .any(|provider| provider.id() == provider_id && provider.metadata().extensions().is_some());
    if key.is_empty() || !lists_servers {
        return McpServerIcons::none();
    }
    let file = directory().join(file_name(provider_id, project_path));
    let (provider_id, project_path) = (provider_id.to_string(), project_path.to_string());
    LISTINGS
        .ask(file, key, move || {
            list(provider_id.clone(), project_path.clone())
        })
        .await
}

async fn list(provider_id: String, project_path: String) -> Result<Found, ExtensionError> {
    let service = service();
    let host = service.host(&provider_id).await?;
    let cli = host.runner()?.in_dir(project_path);
    Ok(icons(service, host.extensions.list_mcp(&cli).await?).await)
}

/// The servers a CLI runs, or the config it reads, changed.
pub async fn forget() {
    let dir = directory();
    if let Err(error) = blocking(move || LISTINGS.outdate(&dir)).await {
        tracing::warn!(%error, "cannot outdate the cached MCP server icons");
    }
}

async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> std::io::Result<T> + Send + 'static,
) -> std::io::Result<T> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(std::io::Error::other)?
}

fn directory() -> PathBuf {
    cache_sibling_dir("mcp-icons").join("servers")
}

fn file_name(provider_id: &str, project_path: &str) -> String {
    let digest = sha256_hex(format!("{provider_id}\0{project_path}").as_bytes());
    format!("{digest}.json")
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    use tokio::sync::Notify;

    use super::*;
    use crate::extensions::McpIcon;

    /// A CLI listing `servers`, each time once `gate` lets it.
    struct Cli {
        listings: &'static Listings,
        file: PathBuf,
        servers: Mutex<Result<Vec<&'static str>, ExtensionError>>,
        gate: Notify,
        started: AtomicUsize,
        _temp: tempfile::TempDir,
    }

    impl Cli {
        fn new(servers: &[&'static str]) -> Arc<Self> {
            let temp = tempfile::tempdir().unwrap();
            Arc::new(Self {
                listings: Box::leak(Box::new(Listings::new())),
                file: temp.path().join("listing.json"),
                servers: Mutex::new(Ok(servers.to_vec())),
                gate: Notify::new(),
                started: AtomicUsize::new(0),
                _temp: temp,
            })
        }

        async fn ask(self: &Arc<Self>, name: &str) -> McpServerIcons {
            let cli = Arc::clone(self);
            let list = move || {
                let cli = Arc::clone(&cli);
                async move {
                    cli.started.fetch_add(1, Ordering::SeqCst);
                    let servers = cli.servers.lock().unwrap().clone();
                    cli.gate.notified().await;
                    Ok(servers?
                        .into_iter()
                        .map(|name| (name.to_string(), Some(vec![icon(name)])))
                        .collect())
                }
            };
            self.listings
                .ask(self.file.clone(), server_key(name), list)
                .await
        }

        async fn until(&self, what: &str, done: impl Fn(&Self) -> bool) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !done(self) {
                assert!(Instant::now() < deadline, "{what}");
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        }

        async fn started(&self, count: usize) {
            self.until("the listing starts", |cli| {
                cli.started.load(Ordering::SeqCst) == count
            })
            .await;
        }

        async fn finish(&self) {
            self.gate.notify_one();
            self.until("the listing ends", |cli| {
                !cli.listings.runs()[&cli.file].running
            })
            .await;
        }
    }

    fn icon(name: &str) -> McpIcon {
        McpIcon {
            src: format!("https://acme.com/{name}.svg"),
            theme: None,
        }
    }

    fn answer(settled: bool, icons: &[&str]) -> McpServerIcons {
        McpServerIcons {
            settled,
            icons: icons.iter().map(|name| icon(name)).collect(),
        }
    }

    #[tokio::test]
    async fn requests_never_wait_and_share_the_listings() {
        let cli = Cli::new(&["acme"]);
        assert_eq!(cli.ask("acme").await, answer(false, &[]));
        cli.started(1).await;
        for gone in ["gone-a", "gone-b", "gone-c"] {
            assert_eq!(cli.ask(gone).await, answer(false, &[]));
        }
        // Asked after the first one started: one more answers all three.
        cli.gate.notify_one();
        cli.started(2).await;
        cli.finish().await;
        assert_eq!(cli.ask("acme").await, answer(true, &["acme"]));
        for gone in ["gone-a", "gone-b", "gone-c"] {
            assert_eq!(cli.ask(gone).await, answer(true, &[]));
        }
        assert_eq!(cli.started.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn a_failed_listing_is_not_tried_again_at_once() {
        let cli = Cli::new(&[]);
        *cli.servers.lock().unwrap() = Err(ExtensionError::failed("offline"));
        cli.ask("acme").await;
        cli.finish().await;
        assert_eq!(cli.ask("acme").await, answer(true, &[]));
        assert_eq!(cli.started.load(Ordering::SeqCst), 1);

        *cli.servers.lock().unwrap() = Ok(vec!["acme"]);
        cli.listings.outdate(cli.file.parent().unwrap()).unwrap();
        assert_eq!(
            cli.ask("acme").await,
            answer(false, &[]),
            "a change may have repaired it"
        );
        cli.finish().await;
        assert_eq!(cli.ask("acme").await, answer(true, &["acme"]));
    }

    #[tokio::test]
    async fn a_failure_from_before_a_change_does_not_hold_back_the_next_listing() {
        let cli = Cli::new(&[]);
        *cli.servers.lock().unwrap() = Err(ExtensionError::failed("broken profile"));
        cli.ask("acme").await;
        cli.started(1).await;
        *cli.servers.lock().unwrap() = Ok(vec!["acme"]);
        cli.listings.outdate(cli.file.parent().unwrap()).unwrap();
        cli.gate.notify_one();
        cli.started(2).await;
        cli.finish().await;
        assert_eq!(cli.ask("acme").await, answer(true, &["acme"]));
    }

    #[tokio::test]
    async fn a_change_keeps_the_logos_but_no_listing_that_started_before_it() {
        let cli = Cli::new(&["old"]);
        cli.ask("old").await;
        cli.finish().await;

        cli.ask("new").await;
        cli.started(2).await;
        *cli.servers.lock().unwrap() = Ok(vec!["new"]);
        cli.listings.outdate(cli.file.parent().unwrap()).unwrap();
        assert_eq!(cli.ask("old").await, answer(false, &["old"]));
        cli.gate.notify_one();
        cli.started(3).await;
        cli.finish().await;
        assert_eq!(cli.ask("new").await, answer(true, &["new"]));
        assert_eq!(
            cli.ask("old").await,
            answer(true, &["old"]),
            "past calls of a removed server keep its logo"
        );
        assert_eq!(cli.started.load(Ordering::SeqCst), 3);
    }
}
