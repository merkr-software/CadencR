//! Cursor's native list includes project, user and team servers. If the CLI
//! cannot enumerate them, leave the MCP approval to the user.
//!
//! `agent mcp list` starts Cursor's CLI, so within this connector process one
//! listing per (binary, cwd) serves every session set up or restored within
//! [`INVENTORY_TTL`] while neither MCP config file changed: the `session/load`
//! after a Full Access restart, or another session on the same connector. A
//! failed listing is not reused.
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use serde_json::Value;
use tokio::sync::watch;

use super::child::Launch;

pub(super) type Inventory = watch::Receiver<Option<HashSet<String>>>;

const INVENTORY_TTL: Duration = Duration::from_secs(60);

/// Size and modification time of each MCP config file Cursor reads, `None`
/// for a file that does not exist.
type Fingerprint = Vec<Option<(u64, SystemTime)>>;

struct CachedInventory {
    fingerprint: Fingerprint,
    started_at: Instant,
    inventory: Inventory,
}

impl CachedInventory {
    fn serves(&self, fingerprint: &Fingerprint, now: Instant) -> bool {
        // A finished listing that found nothing failed: its sender is gone.
        let failed = self.inventory.borrow().is_none() && self.inventory.has_changed().is_err();
        !failed
            && self.fingerprint == *fingerprint
            && now.saturating_duration_since(self.started_at) < INVENTORY_TTL
    }
}

type Cache = HashMap<(PathBuf, PathBuf), CachedInventory>;

fn cache() -> MutexGuard<'static, Cache> {
    static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
    // Plain bookkeeping: a panic elsewhere cannot leave it inconsistent.
    CACHE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// The project's and the user's `.cursor/mcp.json`. A file that exists but
/// cannot be inspected gives no fingerprint: its changes would go unseen, so
/// that folder's listing is not reused.
fn fingerprint(cwd: &Path) -> Option<Fingerprint> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    [Some(cwd.to_path_buf()), home]
        .into_iter()
        .flatten()
        .map(
            |root| match std::fs::metadata(root.join(".cursor/mcp.json")) {
                Ok(metadata) => Some(Some((metadata.len(), metadata.modified().ok()?))),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(None),
                Err(_) => None,
            },
        )
        .collect()
}

/// Discovery starts alongside session setup. Only an eligible permission waits for the result.
pub(super) fn start(launch: &Launch, params: &Value) -> Option<Inventory> {
    let cwd = Path::new(params["cwd"].as_str()?);
    let attached = params["mcpServers"].as_array()?.iter().any(|server| {
        matches!(
            server["name"].as_str(),
            Some("cadencr-browser" | "cadencr-project" | "cadencr-workspace")
        )
    });
    if !attached || !launch.extra_args.is_empty() || !cwd.is_absolute() {
        return None;
    }
    let key = (launch.binary.clone(), cwd.to_owned());
    let fingerprint = fingerprint(cwd);
    let mut cache = cache();
    if let (Some(fingerprint), Some(cached)) = (&fingerprint, cache.get(&key)) {
        if cached.serves(fingerprint, Instant::now()) {
            return Some(cached.inventory.clone());
        }
    }
    let (tx, rx) = watch::channel(None);
    let (binary, cwd) = key.clone();
    tokio::spawn(async move {
        tx.send_replace(native_servers(&binary, &cwd).await);
    });
    match fingerprint {
        Some(fingerprint) => {
            let cached = CachedInventory {
                fingerprint,
                started_at: Instant::now(),
                inventory: rx.clone(),
            };
            cache.insert(key, cached);
        }
        None => {
            cache.remove(&key);
        }
    }
    Some(rx)
}

async fn native_servers(binary: &Path, cwd: &Path) -> Option<HashSet<String>> {
    match crate::cli::run_captured(
        binary,
        &["mcp".into(), "list".into()],
        Some(cwd),
        Duration::from_secs(15),
    )
    .await
    {
        Ok(out) if out.status.success() => parse(std::str::from_utf8(&out.stdout).ok()?),
        _ => {
            eprintln!("Cursor MCP inventory unavailable; using native permission prompts");
            None
        }
    }
}

fn parse(stdout: &str) -> Option<HashSet<String>> {
    if stdout.trim()
        == "No MCP servers configured (expected in .cursor/mcp.json or ~/.cursor/mcp.json)"
    {
        return Some(HashSet::new());
    }
    let mut names = HashSet::new();
    for line in stdout
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let (name, status) = line.split_once(": ")?;
        let recognized = [
            "ready",
            "requires_authentication",
            "loading",
            "disabled",
            "not loaded (needs approval)",
        ]
        .iter()
        .any(|known| {
            status == *known
                || status
                    .strip_prefix(known)
                    .is_some_and(|suffix| suffix.starts_with(" (") && suffix.ends_with(')'))
        }) || status.starts_with("Error: ");
        if !recognized
            || name.is_empty()
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        {
            return None;
        }
        names.insert(name.to_owned());
    }
    (!names.is_empty()).then_some(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cached(sender: &watch::Sender<Option<HashSet<String>>>) -> CachedInventory {
        CachedInventory {
            fingerprint: vec![None],
            started_at: Instant::now(),
            inventory: sender.subscribe(),
        }
    }

    #[test]
    fn a_listing_serves_until_its_ttl_or_a_config_change() {
        let (tx, _) = watch::channel(None);
        let entry = cached(&tx);
        let now = Instant::now();
        // Still listing: later sessions share it.
        assert!(entry.serves(&vec![None], now));
        tx.send_replace(Some(HashSet::new()));
        assert!(entry.serves(&vec![None], now));
        assert!(!entry.serves(&vec![Some((2, SystemTime::UNIX_EPOCH))], now));
        assert!(!entry.serves(&vec![None], now + INVENTORY_TTL));
    }

    #[test]
    fn only_a_missing_config_counts_as_absent() {
        let folder = tempfile::tempdir().unwrap();
        let missing = fingerprint(folder.path()).unwrap();
        assert_eq!(missing[0], None);
        std::fs::create_dir(folder.path().join(".cursor")).unwrap();
        std::fs::write(folder.path().join(".cursor/mcp.json"), "{}").unwrap();
        let present = fingerprint(folder.path()).unwrap();
        assert_eq!(present[0].map(|(len, _)| len), Some(2));
        // `.cursor` is a file here: the config cannot be inspected.
        let blocked = tempfile::tempdir().unwrap();
        std::fs::write(blocked.path().join(".cursor"), "").unwrap();
        assert_eq!(fingerprint(blocked.path()), None);
    }

    #[test]
    fn a_failed_listing_is_not_reused() {
        let (tx, _) = watch::channel(None);
        let entry = cached(&tx);
        drop(tx);
        assert!(!entry.serves(&vec![None], Instant::now()));
    }

    #[test]
    fn requires_a_complete_native_listing() {
        assert_eq!(
            parse("No MCP servers configured (expected in .cursor/mcp.json or ~/.cursor/mcp.json)"),
            Some(HashSet::new())
        );
        assert_eq!(
            parse("cadencr-project: not loaded (needs approval)\ntest-a: Error: Connection failed"),
            Some(HashSet::from(["cadencr-project".into(), "test-a".into()]))
        );
        for unrecognized in [
            "",
            "partial response",
            "warning: native error",
            "server: ready\nextra",
        ] {
            assert!(parse(unrecognized).is_none());
        }
    }
}
