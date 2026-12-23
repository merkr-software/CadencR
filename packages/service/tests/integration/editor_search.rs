use std::fs;
use std::path::Path;
use std::time::{Duration, SystemTime};
use tempfile::TempDir;

use cadencr_service::domain::editor::service;

fn set_modified(path: &Path, seconds: u64) {
    fs::File::open(path)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(seconds))
        .unwrap();
}

fn setup_test_dir() -> TempDir {
    let dir = TempDir::new().unwrap();
    let base = dir.path();

    // Create a few files with known names
    fs::create_dir_all(base.join("src")).unwrap();
    fs::write(base.join("src/main.rs"), "fn main() {}").unwrap();
    fs::write(base.join("src/lib.rs"), "pub mod foo;").unwrap();
    fs::write(base.join("README.md"), "# hello").unwrap();

    set_modified(&base.join("README.md"), 1);
    set_modified(&base.join("src/lib.rs"), 2);
    set_modified(&base.join("src/main.rs"), 3);

    dir
}

fn canonical_root(dir: &TempDir) -> std::path::PathBuf {
    fs::canonicalize(dir.path()).unwrap()
}

#[test]
fn recent_files_returns_files_sorted_by_mtime() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let listing = service::recent_files(&root, 10, false).unwrap();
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
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let files = service::recent_files(&root, 1, false).unwrap().matches;
    assert_eq!(files.len(), 1);
}

#[test]
fn recent_files_includes_dirs_when_requested() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let entries = service::recent_files(&root, 50, true).unwrap().matches;
    let src = entries.iter().find(|e| e.path == "src").expect("src dir");
    assert!(src.is_dir);
}

#[test]
fn fuzzy_search_finds_matching_files() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let results = service::fuzzy_search_files(&root, "main", 10, false)
        .unwrap()
        .matches;

    assert!(!results.is_empty());
    assert!(results[0].path.contains("main"));
    assert!(!results[0].positions.is_empty());
}

#[test]
fn fuzzy_search_returns_empty_for_no_match() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let results = service::fuzzy_search_files(&root, "zzzznotfound", 10, false)
        .unwrap()
        .matches;
    assert!(results.is_empty());
}

#[test]
fn fuzzy_search_respects_limit() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let results = service::fuzzy_search_files(&root, "rs", 1, false)
        .unwrap()
        .matches;
    assert_eq!(results.len(), 1);
}

#[test]
fn fuzzy_search_excludes_dirs_by_default() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let results = service::fuzzy_search_files(&root, "src", 10, false)
        .unwrap()
        .matches;
    assert!(results.iter().all(|r| !r.is_dir));
}

#[test]
fn fuzzy_search_matches_dirs_when_requested() {
    let dir = setup_test_dir();
    let root = canonical_root(&dir);

    let results = service::fuzzy_search_files(&root, "src", 10, true)
        .unwrap()
        .matches;
    let src = results.iter().find(|r| r.path == "src").expect("src dir");
    assert!(src.is_dir);
}

// The normal walk sees local.env, the supplemental walk sees it too and
// also recovers .env.local. A skipped directory must stay skipped.
#[test]
fn both_searches_merge_env_files_once_and_keep_ignored_directories_out() {
    let dir = TempDir::new().unwrap();
    let root = canonical_root(&dir);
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
    let recent = service::recent_files(&root, 10, false).unwrap();
    assert_eq!(recent.matches[0].path, ".env.local");
    let fuzzy = service::fuzzy_search_files(&root, "env", 10, false).unwrap();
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
    let dir = TempDir::new().unwrap();
    let root = canonical_root(&dir);
    for (folder, query, positions) in [("東京", "報告", [3, 4]), ("📁", "原稿", [2, 3])] {
        fs::create_dir(root.join(folder)).unwrap();
        let path = format!("{folder}/{query}.rs");
        fs::write(root.join(&path), "fixture").unwrap();

        let results = service::fuzzy_search_files(&root, query, 10, false).unwrap();
        assert_eq!(results.matches.len(), 1);
        let file = &results.matches[0];
        assert_eq!(file.path, path);
        assert_eq!(file.positions, positions);
        assert!(!file.is_dir);
    }
}
