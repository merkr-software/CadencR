use std::collections::HashSet;
use std::path::Path;
use std::time::SystemTime;

pub use cadencr_file_search_api::FileMatch;
use cadencr_file_search_api::{Candidate, FuzzySearch, RecentFile};

use crate::error::AppError;

mod listing;

use listing::{Listing, ListingGaps};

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

/// Stream eligible entries in walk order. Only the recent list needs the
/// directory entry's metadata while walking.
fn walk(
    project: &Path,
    include_dirs: bool,
    mut visit: impl FnMut(&ignore::DirEntry, String, bool),
) -> Result<ListingGaps, AppError> {
    let mut listing = Listing::new(project);
    for entry in listing.by_ref() {
        let entry = entry?;
        let is_dir = entry.file_type().map(|ft| ft.is_dir()).unwrap_or(true);
        if is_dir && !include_dirs {
            continue;
        }

        let relative = entry
            .path()
            .strip_prefix(project)
            .map_err(|e| AppError::internal(e.to_string()))?
            .to_string_lossy()
            .to_string();
        if relative.is_empty() {
            continue; // the project root itself
        }
        visit(&entry, relative, is_dir);
    }
    Ok(listing.finish())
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
    let mut entries = Vec::new();

    let gaps = walk(project, include_dirs, |entry, relative, is_dir| {
        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);

        entries.push(RecentFile {
            path: relative,
            modified: mtime,
            is_dir,
        });
    })?;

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

    let gaps = walk(project, include_dirs, |_, path, is_dir| score(path, is_dir))?;
    for relative in crate::shared::env_file::find_env_files(project) {
        score(relative, false);
    }
    Ok(FileListing::new(search.finish(limit), gaps))
}
