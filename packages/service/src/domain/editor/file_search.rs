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

#[cfg(test)]
mod ranking_tests {
    use super::*;

    #[test]
    fn ranks_the_file_named_like_the_query_first() {
        let dir = tempfile::tempdir().unwrap();
        for path in [
            "src/invoices/api.ts",
            "src/api/invoices.ts",
            "src/InvoicesTable.tsx",
        ] {
            let full = dir.path().join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, "x").unwrap();
        }
        let root = dir.path().canonicalize().unwrap();
        let results = fuzzy_search_files(&root, "invoices", 10, false).unwrap();
        let paths: Vec<&str> = results.matches.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths[0], "src/api/invoices.ts");
        assert_eq!(paths[1], "src/InvoicesTable.tsx");
    }

    /// Both searches say how many ignore rules they could not apply.
    #[test]
    fn both_searches_report_ignore_rules_they_could_not_parse() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::write(root.join("app.ts"), "x").unwrap();
        std::fs::write(root.join(".gitignore"), "{unclosed\n").unwrap();

        let recent = recent_files(&root, 20, false).unwrap();
        let fuzzy = fuzzy_search_files(&root, "app", 50, false).unwrap();

        assert_eq!(
            (recent.skipped_entries, recent.invalid_ignore_rules),
            (0, 1)
        );
        assert_eq!((fuzzy.skipped_entries, fuzzy.invalid_ignore_rules), (0, 1));
        assert_eq!(fuzzy.matches[0].path, "app.ts");
    }
}

#[cfg(all(test, unix))]
mod skipped_entry_tests {
    use super::listing::tests::Locked;
    use super::*;

    /// Both searches list the readable rest of the tree and say how much
    /// they left out, instead of failing the request.
    #[test]
    fn recent_and_fuzzy_search_report_an_unlistable_directory_as_skipped() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        for path in ["src/app.ts", "build/out/app.js"] {
            let full = root.join(path);
            std::fs::create_dir_all(full.parent().unwrap()).unwrap();
            std::fs::write(full, "x").unwrap();
        }
        let Some(_locked) = Locked::new(&root.join("build/out")) else {
            return;
        };

        let recent = recent_files(&root, 20, false).unwrap();
        let fuzzy = fuzzy_search_files(&root, "app", 50, true).unwrap();

        let recent_paths: Vec<&str> = recent.matches.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(recent_paths, ["src/app.ts"]);
        assert_eq!(recent.skipped_entries, 1);
        assert_eq!(recent.invalid_ignore_rules, 0);
        assert_eq!(fuzzy.matches[0].path, "src/app.ts");
        assert!(fuzzy.matches.iter().all(|m| m.path != "build/out/app.js"));
        assert_eq!(fuzzy.skipped_entries, 1);
    }
}
