use std::cmp::Reverse;
use std::path::Path;
use std::time::SystemTime;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};

use crate::error::AppError;

mod listing;

use listing::{Listing, ListingGaps};

/// A file match result with path and matched character positions.
pub struct FileMatch {
    pub path: String,
    pub positions: Vec<u32>,
    /// True when the entry is a directory (only emitted when the caller
    /// opts in via `include_dirs`).
    pub is_dir: bool,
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

/// Return the `limit` most recently modified entries under `project_root`,
/// plus any env files (which would otherwise be hidden by `.gitignore`).
/// When `include_dirs` is set, directories are returned alongside files
/// (flagged via `FileMatch::is_dir`). `project_root` must already be canonical.
/// Fails only when the root itself cannot be listed; see [`listing`].
pub fn recent_files(
    project_root: &Path,
    limit: usize,
    include_dirs: bool,
) -> Result<FileListing, AppError> {
    let project = project_root;
    let mut entries: Vec<(String, SystemTime, bool)> = Vec::new();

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

        let mtime = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);

        entries.push((relative, mtime, is_dir));
    }
    let gaps = listing.finish();

    // Merge in env files that the standard walk missed because they're
    // gitignored. We resolve mtime so they sort naturally alongside the
    // rest.
    let mut seen: std::collections::HashSet<String> =
        entries.iter().map(|(p, _, _)| p.clone()).collect();
    for rel in crate::shared::env_file::find_env_files(project) {
        if seen.contains(&rel) {
            continue;
        }
        let mtime = std::fs::metadata(project.join(&rel))
            .ok()
            .and_then(|m| m.modified().ok())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        seen.insert(rel.clone());
        entries.push((rel, mtime, false));
    }

    entries.sort_by_key(|entry| std::cmp::Reverse(entry.1));
    entries.truncate(limit);

    let matches = entries
        .into_iter()
        .map(|(path, _, is_dir)| FileMatch {
            path,
            positions: vec![],
            is_dir,
        })
        .collect();
    Ok(FileListing::new(matches, gaps))
}

/// Score one candidate against the fuzzy `pattern` and push it onto
/// `scored` if it matches. Skips duplicates via `seen`. Pulled out as a
/// free function (not a closure) so the borrow checker is happy with the
/// shared `matcher`/`buf`/`seen` state being mutated across both the
/// main walk and the env-file pass.
fn try_score(
    relative: String,
    is_dir: bool,
    pattern: &Pattern,
    matcher: &mut Matcher,
    buf: &mut Vec<char>,
    seen: &mut std::collections::HashSet<String>,
    scored: &mut Vec<(String, u32, Vec<u32>, bool)>,
) {
    if !seen.insert(relative.clone()) {
        return;
    }
    let haystack = Utf32Str::new(&relative, buf);
    let mut indices = Vec::new();
    if let Some(score) = pattern.indices(haystack, matcher, &mut indices) {
        scored.push((relative, score, indices, is_dir));
    }
}

/// Fuzzy-search entries under `project_root` matching `query`.
/// Returns up to `limit` results sorted by match score, with match positions.
/// When `include_dirs` is set, directories are scored alongside files
/// (flagged via `FileMatch::is_dir`). `project_root` must already be canonical.
/// Fails only when the root itself cannot be listed; see [`listing`].
pub fn fuzzy_search_files(
    project_root: &Path,
    query: &str,
    limit: usize,
    include_dirs: bool,
) -> Result<FileListing, AppError> {
    let project = project_root;

    let pattern = Pattern::parse(query, CaseMatching::Smart, Normalization::Smart);
    let mut matcher = Matcher::new(Config::DEFAULT);
    let mut scored: Vec<(String, u32, Vec<u32>, bool)> = Vec::new();
    let mut buf = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

    // Score the main walk + the env-file pass through a single helper so
    // we stream entries straight into the scorer instead of materialising
    // an intermediate `candidates` Vec.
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
        try_score(
            relative,
            is_dir,
            &pattern,
            &mut matcher,
            &mut buf,
            &mut seen,
            &mut scored,
        );
    }
    let gaps = listing.finish();
    for relative in crate::shared::env_file::find_env_files(project) {
        try_score(
            relative,
            false,
            &pattern,
            &mut matcher,
            &mut buf,
            &mut seen,
            &mut scored,
        );
    }

    rank_matches(project, query, &mut scored);
    scored.truncate(limit);

    let matches = scored
        .into_iter()
        .map(|(path, _, positions, is_dir)| FileMatch {
            path,
            positions,
            is_dir,
        })
        .collect();
    Ok(FileListing::new(matches, gaps))
}

/// How directly an entry's own name answers the query — what a person typing
/// `@invoice` means first: the file *called* that, then names starting with
/// it, then names containing it, then any fuzzy path match. `query` is
/// already trimmed and lowercased.
fn name_bucket(relative: &str, query: &str) -> u8 {
    if query.is_empty() {
        return 3;
    }
    let name = relative
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(relative)
        .to_lowercase();
    let stem = name.split('.').next().unwrap_or(&name);
    if name == query || stem == query {
        0
    } else if name.starts_with(query) {
        1
    } else if name.contains(query) {
        2
    } else {
        3
    }
}

/// Recency only breaks ties among the best candidates; stat'ing every match
/// of a broad query in a large repository would cost more than it buys.
const RECENCY_WINDOW: usize = 200;

/// Order fuzzy matches: name bucket, then match score, then — within the top
/// window — the most recently modified, then the shorter path. Each key is
/// computed once per entry, not once per comparison.
fn rank_matches(project: &Path, query: &str, scored: &mut [(String, u32, Vec<u32>, bool)]) {
    let query = query.trim().to_lowercase();
    scored.sort_by_cached_key(|(path, score, ..)| {
        (name_bucket(path, &query), Reverse(*score), path.len())
    });
    let window = scored.len().min(RECENCY_WINDOW);
    scored[..window].sort_by_cached_key(|(path, score, ..)| {
        let modified = std::fs::metadata(project.join(path))
            .and_then(|meta| meta.modified())
            .unwrap_or(SystemTime::UNIX_EPOCH);
        (
            name_bucket(path, &query),
            Reverse(*score),
            Reverse(modified),
            path.len(),
        )
    });
}

#[cfg(test)]
mod ranking_tests {
    use super::*;

    #[test]
    fn exact_name_beats_prefix_beats_contains_beats_fuzzy() {
        assert_eq!(name_bucket("src/api/invoices.ts", "invoices"), 0);
        assert_eq!(name_bucket("src/api/invoices.ts", "invoices.ts"), 0);
        assert_eq!(name_bucket("src/api/invoices.ts", "invo"), 1);
        assert_eq!(name_bucket("src/components/InvoiceTable.tsx", "table"), 2);
        assert_eq!(name_bucket("src/invoices/api.ts", "invoices"), 3);
        assert_eq!(name_bucket("src/components/", "components"), 0);
    }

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
