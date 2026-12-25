//! Watches `~/.cadencr/plugins/bundles` and tells clients what changed, through
//! the channels tabs and themes already have: a part reloads exactly like a tab
//! or theme with a folder of its own.
//!
//! What is no tab or theme (a provider's build, `plugin.json` itself) is
//! announced as a `PluginTabChangedEvent` naming the plugin.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use cadencr_plugin_core::plugin::{PluginMemberKind, MANIFEST_FILE_NAME};
use notify_debouncer_mini::notify::RecursiveMode;
use tokio::sync::broadcast;
use tracing::warn;

use super::members::{self, Member};
use crate::domain::plugin_tabs::watcher::{is_loaded_file, roots_of};
use crate::domain::plugin_tabs::PluginTabChangedEvent;
use crate::domain::themes::{paths::THEME_FILE_NAME, ThemesChangeEvent};
use crate::shared::discard::IgnoreClosed;
use crate::shared::file_watch::watch_dir_coalesced;

const DEBOUNCE: Duration = Duration::from_millis(250);
/// Distinct changes one burst may queue before the forwarder reads them.
const QUEUE: usize = 256;

/// What one changed path means.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Change {
    Tab(String),
    Theme(String),
    /// A provider part's build or descriptor.
    Provider(String),
    /// `plugin.json` of this plugin.
    Manifest(String),
    /// This plugin's folder, or the folder of one of its parts: it appeared,
    /// went away, or only its own metadata changed.
    Folder(String),
}

/// Start watching `dir`, created first: `notify` cannot watch a missing path.
/// Runs inside a Tokio runtime.
pub fn start(
    dir: &Path,
    tabs: broadcast::Sender<PluginTabChangedEvent>,
    themes: broadcast::Sender<ThemesChangeEvent>,
) {
    if let Err(error) = crate::shared::secure_fs::create_dir_owner_only(dir) {
        warn!(dir = %dir.display(), "failed to create the plugins dir: {error}");
        return;
    }
    let (changes, received) = broadcast::channel(QUEUE);
    let known = Known::read(dir);
    let roots = roots_of(dir);
    watch_dir_coalesced(
        dir,
        RecursiveMode::Recursive,
        DEBOUNCE,
        changes,
        move |path| change_of(&roots, path),
    );
    tokio::spawn(forward(received, known, tabs, themes));
}

async fn forward(
    mut received: broadcast::Receiver<Change>,
    mut known: Known,
    tabs: broadcast::Sender<PluginTabChangedEvent>,
    themes: broadcast::Sender<ThemesChangeEvent>,
) {
    let tab = |id: String| tabs.send(PluginTabChangedEvent::plugin(id)).ignore_closed();
    let theme = |id: String| themes.send(ThemesChangeEvent { id }).ignore_closed();
    loop {
        let parts = match received.recv().await {
            Ok(Change::Tab(id) | Change::Provider(id)) => {
                tab(id);
                continue;
            }
            Ok(Change::Theme(id)) => {
                theme(id);
                continue;
            }
            Ok(Change::Manifest(id)) => known.refresh(&id).map(|parts| (id, parts)),
            Ok(Change::Folder(id)) => known
                .refresh(&id)
                .filter(|parts| parts.changed)
                .map(|parts| (id, parts)),
            // Every client reads the folders again on the next event; the
            // parts known here are read again now.
            Err(broadcast::error::RecvError::Lagged(_)) => {
                known = Known::read(&known.root);
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => return,
        };
        let Some((id, parts)) = parts else { continue };
        for part in parts.touched {
            match part.kind {
                PluginMemberKind::Tab | PluginMemberKind::Page => tab(part.id),
                PluginMemberKind::Theme => theme(part.id),
                PluginMemberKind::Provider | PluginMemberKind::Lsp => {}
            }
        }
        tab(id);
    }
}

/// The parts each plugin had when last read: a part taken out of `plugin.json`
/// has to be announced too.
struct Known {
    root: PathBuf,
    parts: HashMap<String, Vec<Member>>,
}

struct Refreshed {
    changed: bool,
    /// The parts of before and of now, each once.
    touched: Vec<Member>,
}

impl Known {
    fn read(root: &Path) -> Self {
        let parts = match members::list(root) {
            Ok(bundles) => bundles
                .iter()
                .map(|bundle| (bundle.id.clone(), bundle.members()))
                .collect(),
            Err(error) => {
                warn!("could not read the plugins being built: {error}");
                HashMap::new()
            }
        };
        Self {
            root: root.to_path_buf(),
            parts,
        }
    }

    /// Read plugin `id` again; `None` when it was and is not there.
    fn refresh(&mut self, id: &str) -> Option<Refreshed> {
        let before = self.parts.remove(id);
        let now = members::get(&self.root, id)
            .ok()
            .map(|bundle| bundle.members());
        if before.is_none() && now.is_none() {
            return None;
        }
        let changed = before != now;
        let mut touched = before.unwrap_or_default();
        for part in now.iter().flatten() {
            if !touched.contains(part) {
                touched.push(part.clone());
            }
        }
        if let Some(now) = now {
            self.parts.insert(id.to_owned(), now);
        }
        Some(Refreshed { changed, touched })
    }
}

/// What `path` changes, if Cadencr loads it. Dot-folders and the folders
/// package managers and compilers fill are refused by name, before any file is
/// read: they report thousands of paths.
fn change_of(roots: &[PathBuf], path: &Path) -> Option<Change> {
    let (root, relative) = roots
        .iter()
        .find_map(|root| Some((root, path.strip_prefix(root).ok()?)))?;
    let mut segments = Vec::new();
    for component in relative.components() {
        let Component::Normal(segment) = component else {
            return None;
        };
        let segment = segment.to_str()?;
        if segment.starts_with('.') || matches!(segment, "node_modules" | "target") {
            return None;
        }
        segments.push(segment);
    }
    let (id, rest) = segments.split_first()?;
    match rest {
        [] => return Some(Change::Folder((*id).to_owned())),
        [MANIFEST_FILE_NAME] => return Some(Change::Manifest((*id).to_owned())),
        _ => {}
    }
    let parts = members::get(root, id).ok()?.members();
    let (part, inside) = parts.iter().find_map(|part| {
        let folder: Vec<&str> = part.path.split('/').collect();
        Some((part, rest.strip_prefix(folder.as_slice())?))
    })?;
    if inside.is_empty() {
        return Some(Change::Folder((*id).to_owned()));
    }
    let part_id = part.id.clone();
    match part.kind {
        PluginMemberKind::Tab | PluginMemberKind::Page => {
            is_loaded_file(&part.directory, inside).then_some(Change::Tab(part_id))
        }
        PluginMemberKind::Theme => (inside == [THEME_FILE_NAME]).then_some(Change::Theme(part_id)),
        PluginMemberKind::Provider => {
            let descriptor = part.descriptor.as_deref()?.file_name()?.to_str()?;
            (inside[0] == "bin" || inside == [descriptor])
                .then(|| Change::Provider((*id).to_owned()))
        }
        PluginMemberKind::Lsp => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::plugin_bundles::members::tests::write_bundle;

    #[test]
    fn a_path_is_a_change_of_the_part_that_loads_it() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path().canonicalize().unwrap();
        write_bundle(
            &root,
            "aurora",
            &[
                ("tab", "aurora-tab"),
                ("theme", "parts/aurora-theme"),
                ("provider", "aurora-agent"),
            ],
        );
        let changed = |path: &str| change_of(std::slice::from_ref(&root), &root.join(path));
        let aurora = || "aurora".to_string();
        for (path, expected) in [
            ("aurora", Change::Folder(aurora())),
            ("aurora/plugin.json", Change::Manifest(aurora())),
            ("aurora/aurora-tab", Change::Folder(aurora())),
            (
                "aurora/aurora-tab/tab.json",
                Change::Tab("aurora-tab".into()),
            ),
            (
                "aurora/aurora-tab/dist/a.js",
                Change::Tab("aurora-tab".into()),
            ),
            (
                "aurora/parts/aurora-theme/theme.json",
                Change::Theme("aurora-theme".into()),
            ),
            (
                "aurora/aurora-agent/bin/provider",
                Change::Provider(aurora()),
            ),
            (
                "aurora/aurora-agent/aurora-agent.json",
                Change::Provider(aurora()),
            ),
        ] {
            assert_eq!(changed(path), Some(expected), "{path}");
        }
        for ignored in [
            "",
            ".trash",
            "aurora/README.md",
            "aurora/.git/index",
            "aurora/aurora-tab/src/App.tsx",
            "aurora/aurora-tab/node_modules/x/icon.svg",
            "aurora/aurora-agent/target/debug/provider",
            "aurora/parts/aurora-theme/THEME.md",
            "borealis/aurora-tab/tab.json",
        ] {
            assert_eq!(changed(ignored), None, "{ignored}");
        }
    }

    #[tokio::test]
    async fn a_part_taken_out_of_the_manifest_is_announced() {
        let root = tempfile::tempdir().unwrap();
        write_bundle(
            root.path(),
            "aurora",
            &[("tab", "aurora-tab"), ("theme", "aurora-theme")],
        );
        let (changes, received) = broadcast::channel(QUEUE);
        let (tabs, mut tab_events) = broadcast::channel(16);
        let (themes, mut theme_events) = broadcast::channel(16);
        let known = Known::read(root.path());
        // Nothing changed but the folder's own metadata: nobody is told.
        changes.send(Change::Folder("aurora".into())).unwrap();
        // A folder that never was one.
        changes.send(Change::Manifest("borealis".into())).unwrap();
        changes.send(Change::Provider("sent".into())).unwrap();
        let forwarding = tokio::spawn(forward(received, known, tabs, themes));
        assert_eq!(tab_events.recv().await.unwrap().plugin_id, "sent");
        assert!(theme_events.try_recv().is_err());

        write_bundle(root.path(), "aurora", &[("page", "aurora-page")]);
        changes.send(Change::Manifest("aurora".into())).unwrap();
        drop(changes);
        forwarding.await.unwrap();
        let mut told = Vec::new();
        while let Ok(event) = tab_events.recv().await {
            told.push(event.plugin_id);
        }
        assert_eq!(told, ["aurora-tab", "aurora-page", "aurora"]);
        assert_eq!(theme_events.recv().await.unwrap().id, "aurora-theme");
    }
}
