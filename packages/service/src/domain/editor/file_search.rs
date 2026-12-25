use std::collections::HashSet;
use std::path::Path;
use std::time::SystemTime;

pub use cadencr_file_search_api::FileMatch;
use cadencr_file_search_api::{Candidate, FuzzySearch, RecentFile};

use crate::error::AppError;

mod listing;

use listing::ListingGaps;

pub struct FileSearch {
    pub fuzzy: for<'a> fn(&'a str) -> Box<dyn FuzzySearch<'a> + 'a>,
    pub recent: fn(Vec<RecentFile>, usize) -> Vec<FileMatch>,
}

#[linkme::distributed_slice]
pub static FILE_SEARCH_ENGINES: [FileSearch];

// Host unit tests don't link an engine: the searches are tested with the real one
// in `packages/service/tests/integration/editor_search.rs`.
fn engine() -> &'static FileSearch {
    let [engine] = &FILE_SEARCH_ENGINES[..] else {
        panic!("link exactly one file search engine through cadencr_service");
    };
    engine
}

/// What a file search found, and what of the tree it could not cover.
pub struct FileListing {
    pub matches: Vec<FileMatch>,
    /// Entries the walk could not read and left out, with everything under
    /// a directory it could not list: `matches` may be missing some when
    /// this is not zero.
    pub skipped_entries: u32,
    /// Ignore-file lines that could not be parsed and so were not applied:
    /// `matches` may hold files they would have hidden.
    pub invalid_ignore_rules: u32,
}

impl FileListing {
    fn new(matches: Vec<FileMatch>, gaps: ListingGaps) -> Self {
        Self {
            matches,
            skipped_entries: gaps.skipped_entries,
            invalid_ignore_rules: gaps.invalid_ignore_rules,
        }
    }
}

fn modified_at(project: &Path, path: &str) -> SystemTime {
    std::fs::metadata(project.join(path))
        .and_then(|meta| meta.modified())
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

/// An eligible entry, and what `read` took from it on the walker threads.
struct Found<M> {
    path: String,
    is_dir: bool,
    read: M,
}

/// The eligible entries sorted by path, so that equal results always come in
/// the same order. Only the recent list needs the entry's metadata.
fn walk<M: Send>(
    project: &Path,
    include_dirs: bool,
    read: impl Fn(&ignore::DirEntry) -> M + Sync,
) -> Result<(Vec<Found<M>>, ListingGaps), AppError> {
    let (mut entries, gaps) = listing::list(project, |entry| {
        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(true);
        if entry.depth() == 0 || (is_dir && !include_dirs) {
            return None;
        }
        // Every entry is under the root it was walked from.
        let path = entry.path().strip_prefix(project).ok()?;
        Some(Found {
            path: path.to_string_lossy().into_owned(),
            is_dir,
            read: read(entry),
        })
    })?;
    entries.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    Ok((entries, gaps))
}

/// Return the `limit` most recently modified entries under `project`,
/// plus any env files (which would otherwise be hidden by `.gitignore`).
/// When `include_dirs` is set, directories are returned alongside files
/// (flagged via `FileMatch::is_dir`). `project` must already be canonical.
/// Fails only when the root itself cannot be listed; see [`listing`].
pub fn recent_files(
    project: &Path,
    limit: usize,
    include_dirs: bool,
) -> Result<FileListing, AppError> {
    let (found, gaps) = walk(project, include_dirs, |entry| {
        entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH)
    })?;
    let mut entries = found
        .into_iter()
        .map(|entry| RecentFile {
            path: entry.path,
            modified: entry.read,
            is_dir: entry.is_dir,
        })
        .collect();

    merge_env_files(project, &mut entries);
    Ok(FileListing::new((engine().recent)(entries, limit), gaps))
}

/// Keep the order of the supplemental walk for equal dates. Index only the
/// env names, so we don't copy every path in the tree to find the missing ones.
fn merge_env_files(project: &Path, entries: &mut Vec<RecentFile>) {
    let env = crate::shared::env_file::find_env_files(project);
    let mut missing: HashSet<_> = env.iter().collect();
    for entry in entries.iter() {
        if missing.is_empty() {
            return;
        }
        missing.remove(&entry.path);
    }
    for path in &env {
        if missing.remove(path) {
            entries.push(RecentFile {
                path: path.clone(),
                modified: modified_at(project, path),
                is_dir: false,
            });
        }
    }
}

/// Fuzzy-search entries under `project` matching `query`.
/// Returns up to `limit` results sorted by match score, with match positions.
/// When `include_dirs` is set, directories are scored alongside files
/// (flagged via `FileMatch::is_dir`). `project` must already be canonical.
/// Fails only when the root itself cannot be listed; see [`listing`].
pub fn fuzzy_search_files(
    project: &Path,
    query: &str,
    limit: usize,
    include_dirs: bool,
) -> Result<FileListing, AppError> {
    let modified = |path: &str| modified_at(project, path);
    let mut search = (engine().fuzzy)(query);
    let mut score = |path, is_dir| {
        search.push(
            Candidate::builder()
                .path(path)
                .is_dir(is_dir)
                .lookup(&modified)
                .build(),
        );
    };

    let (found, gaps) = walk(project, include_dirs, |_| ())?;
    for entry in found {
        score(entry.path, entry.is_dir);
    }
    for relative in crate::shared::env_file::find_env_files(project) {
        score(relative, false);
    }
    Ok(FileListing::new(search.finish(limit), gaps))
}
