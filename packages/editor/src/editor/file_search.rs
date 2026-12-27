use std::collections::HashSet;
use std::path::Path;
use std::time::SystemTime;

use crate::error::AppError;

mod listing;
mod ranking;
#[cfg(test)]
mod test_support;

use listing::ListingGaps;
pub use ranking::FileMatch;
use ranking::{Candidate, FuzzySearch, RecentFile};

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
    Ok(FileListing::new(ranking::recent(entries, limit), gaps))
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
    let mut search = FuzzySearch::new(query);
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

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::Duration;

    use tempfile::TempDir;

    #[cfg(unix)]
    use super::test_support::Locked;
    use super::test_support::{canonical_tempdir, write};
    use super::*;

    fn set_modified(path: &Path, seconds: u64) {
        fs::File::open(path)
            .unwrap()
            .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
            .unwrap();
    }

    fn setup_test_dir() -> (TempDir, PathBuf) {
        let (dir, root) = canonical_tempdir();
        for (path, content, seconds) in [
            ("README.md", "# hello", 1),
            ("src/lib.rs", "pub mod foo;", 2),
            ("src/main.rs", "fn main() {}", 3),
        ] {
            write(&root, path, content);
            set_modified(&root.join(path), seconds);
        }
        (dir, root)
    }

    #[test]
    fn recent_files_returns_files_sorted_by_mtime() {
        let (_dir, root) = setup_test_dir();

        let listing = recent_files(&root, 10, false).unwrap();
        let files = listing.matches;

        assert_eq!(listing.skipped_entries, 0);
        assert!(!files.is_empty());
        // main.rs was touched last, should be first
        assert_eq!(files[0].path, "src/main.rs");
        // Files-only by default
        assert!(files.iter().all(|f| !f.is_dir));
    }

    #[test]
    fn recent_files_respects_limit() {
        let (_dir, root) = setup_test_dir();

        let files = recent_files(&root, 1, false).unwrap().matches;
        assert_eq!(files.len(), 1);
    }

    #[test]
    fn recent_files_includes_dirs_when_requested() {
        let (_dir, root) = setup_test_dir();

        let entries = recent_files(&root, 50, true).unwrap().matches;
        let src = entries.iter().find(|e| e.path == "src").expect("src dir");
        assert!(src.is_dir);
    }

    #[test]
    fn fuzzy_search_finds_matching_files() {
        let (_dir, root) = setup_test_dir();

        let results = fuzzy_search_files(&root, "main", 10, false)
            .unwrap()
            .matches;

        assert!(!results.is_empty());
        assert!(results[0].path.contains("main"));
        assert!(!results[0].positions.is_empty());
    }

    #[test]
    fn fuzzy_search_returns_empty_for_no_match() {
        let (_dir, root) = setup_test_dir();

        let results = fuzzy_search_files(&root, "zzzznotfound", 10, false)
            .unwrap()
            .matches;
        assert!(results.is_empty());
    }

    #[test]
    fn fuzzy_search_respects_limit() {
        let (_dir, root) = setup_test_dir();

        let results = fuzzy_search_files(&root, "rs", 1, false).unwrap().matches;
        assert_eq!(results.len(), 1);
    }

    #[test]
    fn fuzzy_search_excludes_dirs_by_default() {
        let (_dir, root) = setup_test_dir();

        let results = fuzzy_search_files(&root, "src", 10, false).unwrap().matches;
        assert!(results.iter().all(|r| !r.is_dir));
    }

    #[test]
    fn fuzzy_search_matches_dirs_when_requested() {
        let (_dir, root) = setup_test_dir();

        let results = fuzzy_search_files(&root, "src", 10, true).unwrap().matches;
        let src = results.iter().find(|r| r.path == "src").expect("src dir");
        assert!(src.is_dir);
    }

    // The normal walk sees local.env, the supplemental walk sees it too and
    // also recovers .env.local. A skipped directory must stay skipped.
    #[test]
    fn both_searches_merge_env_files_once_and_keep_ignored_directories_out() {
        let (_dir, root) = canonical_tempdir();
        for path in [".git", "ignored"] {
            fs::create_dir(root.join(path)).unwrap();
        }
        fs::write(root.join(".gitignore"), ".env*\nignored/\n").unwrap();
        for path in [
            "local.env",
            ".env.local",
            "ignored/hidden.env",
            ".git/internal.env",
        ] {
            fs::write(root.join(path), "fixture").unwrap();
        }
        for (name, seconds) in [(".gitignore", 1), ("local.env", 2), (".env.local", 3)] {
            set_modified(&root.join(name), seconds);
        }
        let recent = recent_files(&root, 10, false).unwrap();
        assert_eq!(recent.matches[0].path, ".env.local");
        let fuzzy = fuzzy_search_files(&root, "env", 10, false).unwrap();
        for listing in [&recent, &fuzzy] {
            let mut paths: Vec<_> = listing
                .matches
                .iter()
                .filter(|m| m.path.contains("env"))
                .map(|m| m.path.as_str())
                .collect();
            paths.sort_unstable();
            assert_eq!(paths, [".env.local", "local.env"]);
        }
    }

    #[test]
    fn unicode_positions_are_character_offsets_in_the_relative_path() {
        let (_dir, root) = canonical_tempdir();
        for (folder, query, positions) in [("東京", "報告", [3, 4]), ("📁", "原稿", [2, 3])]
        {
            fs::create_dir(root.join(folder)).unwrap();
            let path = format!("{folder}/{query}.rs");
            fs::write(root.join(&path), "fixture").unwrap();

            let results = fuzzy_search_files(&root, query, 10, false).unwrap();
            assert_eq!(results.matches.len(), 1);
            let file = &results.matches[0];
            assert_eq!(file.path, path);
            assert_eq!(file.positions, positions);
            assert!(!file.is_dir);
        }
    }

    #[test]
    fn ranks_the_file_named_like_the_query_first() {
        let (_dir, root) = canonical_tempdir();
        for path in [
            "src/invoices/api.ts",
            "src/api/invoices.ts",
            "src/InvoicesTable.tsx",
        ] {
            write(&root, path, "x");
        }
        let results = fuzzy_search_files(&root, "invoices", 10, false).unwrap();
        let paths: Vec<&str> = results.matches.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths[0], "src/api/invoices.ts");
        assert_eq!(paths[1], "src/InvoicesTable.tsx");
    }

    /// Both searches say how many ignore rules they could not apply.
    #[test]
    fn both_searches_report_ignore_rules_they_could_not_parse() {
        let (_dir, root) = canonical_tempdir();
        fs::create_dir_all(root.join(".git")).unwrap();
        write(&root, "app.ts", "x");
        write(&root, ".gitignore", "{unclosed\n");

        let recent = recent_files(&root, 20, false).unwrap();
        let fuzzy = fuzzy_search_files(&root, "app", 50, false).unwrap();

        assert_eq!(
            (recent.skipped_entries, recent.invalid_ignore_rules),
            (0, 1)
        );
        assert_eq!((fuzzy.skipped_entries, fuzzy.invalid_ignore_rules), (0, 1));
        assert_eq!(fuzzy.matches[0].path, "app.ts");
    }

    /// Both searches list the readable rest of the tree and say how much
    /// they left out, instead of failing the request.
    #[cfg(unix)]
    #[test]
    fn recent_and_fuzzy_search_report_an_unlistable_directory_as_skipped() {
        let (_dir, root) = canonical_tempdir();
        for path in ["src/app.ts", "build/out/app.js"] {
            write(&root, path, "x");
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
