//! The walk behind the file search (`recent_files`, `fuzzy_search_files`).
//!
//! One unreadable entry must not cost the whole list: the `ignore` walker
//! keeps going after it reports a failure, and so does the search. What the
//! walker yields falls in four groups:
//!
//! - a failure of the root itself (depth 0) ends the walk: with
//!   [`FILE_SEARCH_ROOT_UNREADABLE`] when the folder is gone, not a folder or
//!   not readable (something the user can fix), as an internal error for any
//!   other cause (too many open files, an I/O error: the service's fault);
//! - a failure further down (a directory it may not list) leaves that entry,
//!   and its subtree, out and is counted in [`ListingGaps::skipped_entries`],
//!   so the user is told the list may be incomplete;
//! - an entry removed mid-walk (`NotFound` further down) is dropped and only
//!   logged: nothing that exists is missing;
//! - an ignore file the walk applies (`.gitignore`, `.ignore`, here or in a
//!   parent folder; `info/exclude` is taken as applied, an approximation)
//!   with lines the matcher cannot parse is counted in
//!   [`ListingGaps::invalid_ignore_rules`]: those lines are not applied, so
//!   files they would hide may be listed, and the user is told so.
//!
//! Traversal failures always carry a depth (`ignore` builds them from
//! `walkdir`'s); ignore-file failures never do. Entries whose own ignore file
//! failed are still yielded, with the failure in `DirEntry::error`.

use std::cell::OnceCell;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use axum::http::StatusCode;

use crate::error::AppError;

/// A file search whose root folder is gone, not a folder, or not readable.
pub(super) const FILE_SEARCH_ROOT_UNREADABLE: &str = "FILE_SEARCH_ROOT_UNREADABLE";

/// What a finished walk could not cover, for the response.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub(super) struct ListingGaps {
    /// Entries left out because they could not be read.
    pub(super) skipped_entries: u32,
    /// Lines of applied ignore files that the matcher could not parse, so
    /// were not applied. Not counted:
    /// - a `.gitignore` the walk does not apply (outside any repository, or
    ///   above the project's repository root);
    /// - an ignore file that could not be read at all: the `ignore` crate
    ///   drops a lone read error, keeping it only beside parse errors of the
    ///   same file;
    /// - a `.git` file (worktree, submodule) that could not be read: no
    ///   pattern is lost, only `info/exclude` is not found;
    /// - the global excludes file (`core.excludesFile`,
    ///   `~/.config/git/ignore`): the crate only logs its errors at debug
    ///   level, so they never reach the walk.
    pub(super) invalid_ignore_rules: u32,
}

/// Every readable entry under a project root, in walk order, the root first.
/// Iterate it `by_ref()`, then call [`Listing::finish`] for what it left out.
pub(super) struct Listing {
    walk: ignore::Walk,
    project: PathBuf,
    /// The repository the project is in, found on the first ignore-file
    /// failure above the project.
    project_repository: OnceCell<Option<PathBuf>>,
    gaps: ListingGaps,
    /// Entries removed while the walk ran: logged, never reported.
    vanished_entries: u32,
    /// The first failure met, for the log line.
    first_failure: Option<String>,
}

impl Listing {
    /// The walk under `project` (canonical). Dotfiles are included — the
    /// default filter would hide `.env` with everything else dot-prefixed —
    /// and `.git` is skipped for cost. Gitignored env files are pulled in
    /// separately by `env_file::find_env_files` at the call sites: the
    /// `ignore` crate's override matcher can't be used here without dropping
    /// every non-env file.
    pub(super) fn new(project: &Path) -> Self {
        let mut walker = ignore::WalkBuilder::new(project);
        walker
            .hidden(false)
            .filter_entry(|entry| entry.file_name() != ".git");
        Self {
            walk: walker.build(),
            project: project.to_path_buf(),
            project_repository: OnceCell::new(),
            gaps: ListingGaps::default(),
            vanished_entries: 0,
            first_failure: None,
        }
    }

    /// What the walk could not cover. The response tells the user; the debug
    /// log keeps the first failure for diagnosis.
    pub(super) fn finish(self) -> ListingGaps {
        if let Some(first_failure) = &self.first_failure {
            tracing::debug!(
                skipped_entries = self.gaps.skipped_entries,
                invalid_ignore_rules = self.gaps.invalid_ignore_rules,
                vanished_entries = self.vanished_entries,
                %first_failure,
                "file search went on past what it could not read"
            );
        }
        self.gaps
    }

    /// A failure below the root: an entry gone since its directory was read
    /// is not missing; anything else left that entry out.
    fn count_entry_failure(&mut self, error: &ignore::Error) {
        if io_kind(error) == Some(ErrorKind::NotFound) {
            self.vanished_entries = self.vanished_entries.saturating_add(1);
        } else {
            self.gaps.skipped_entries = self.gaps.skipped_entries.saturating_add(1);
        }
        self.remember(error);
    }

    fn count_ignore_file_error(&mut self, error: &ignore::Error) {
        let failures = self.rule_failures(error, None);
        self.gaps.invalid_ignore_rules = self.gaps.invalid_ignore_rules.saturating_add(failures);
        self.remember(error);
    }

    /// The lines of applied ignore files one error stands for: a partial
    /// error holds one per line (or file) that failed, each under the path of
    /// its file. A path-less glob-set build failure (`Glob { glob: None }`)
    /// counts once: it drops every rule of its directory's ignore files, so
    /// files they hide do show, though which file it was is unknown.
    fn rule_failures(&self, error: &ignore::Error, file: Option<&Path>) -> u32 {
        match error {
            ignore::Error::Partial(errors) => errors
                .iter()
                .map(|error| self.rule_failures(error, file))
                .fold(0, u32::saturating_add),
            ignore::Error::WithPath { path, err } => self.rule_failures(err, Some(path)),
            ignore::Error::WithLineNumber { err, .. } | ignore::Error::WithDepth { err, .. } => {
                self.rule_failures(err, file)
            }
            _ => u32::from(file.is_none_or(|file| !is_git_link(file) && self.applies(file))),
        }
    }

    /// Whether the walk applies the ignore file at `file`. With `require_git`
    /// (the walker's default) a `.gitignore` applies only inside a repository
    /// (a `.git` or `.jj` beside it or above), and one above the project only
    /// up to the project's repository root — so a broken `~/.gitignore` is
    /// not counted against every project. Other ignore files (`.ignore`,
    /// `info/exclude`) are taken as applied.
    fn applies(&self, file: &Path) -> bool {
        let (Some(dir), Some(".gitignore")) =
            (file.parent(), file.file_name().and_then(|n| n.to_str()))
        else {
            return true;
        };
        if dir.starts_with(&self.project) {
            return nearest_repository(dir).is_some();
        }
        self.project_repository
            .get_or_init(|| nearest_repository(&self.project).map(Path::to_path_buf))
            .as_deref()
            .is_some_and(|repository| dir.starts_with(repository))
    }

    fn remember(&mut self, error: &ignore::Error) {
        if self.first_failure.is_none() {
            self.first_failure = Some(error.to_string());
        }
    }
}

impl Iterator for Listing {
    type Item = Result<ignore::DirEntry, AppError>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let error = match self.walk.next()? {
                Ok(entry) => {
                    if let Some(error) = entry.error() {
                        self.count_ignore_file_error(error);
                    }
                    return Some(Ok(entry));
                }
                Err(error) => error,
            };
            match error.depth() {
                Some(0) => return Some(Err(root_failure(&error))),
                Some(_) => self.count_entry_failure(&error),
                None => self.count_ignore_file_error(&error),
            }
        }
    }
}

fn io_kind(error: &ignore::Error) -> Option<ErrorKind> {
    error.io_error().map(std::io::Error::kind)
}

/// A `.git` file the walker could not read to find `info/exclude` (a
/// worktree's or submodule's link): a read failure, not a pattern.
fn is_git_link(file: &Path) -> bool {
    file.file_name().is_some_and(|name| name == ".git")
}

/// The closest of `dir` and its ancestors holding a repository, as the
/// walker detects one.
fn nearest_repository(dir: &Path) -> Option<&Path> {
    dir.ancestors()
        .find(|dir| dir.join(".git").exists() || dir.join(".jj").exists())
}

/// The root could not be listed. A cause the user can act on is a coded 409
/// naming it; any other is the service's own failure, reported as internal.
/// Neither message holds the path.
fn root_failure(error: &ignore::Error) -> AppError {
    let cause = match io_kind(error) {
        Some(ErrorKind::NotFound) => "the project folder no longer exists",
        Some(ErrorKind::NotADirectory) => "the project path is no longer a folder",
        Some(ErrorKind::PermissionDenied) => "permission to read the project folder was denied",
        kind => {
            let os_error = error.io_error().and_then(os_error_code);
            return AppError::internal(format!(
                "file search could not list its root: {kind:?}, os error {os_error:?}"
            ));
        }
    };
    AppError::coded(
        StatusCode::CONFLICT,
        FILE_SEARCH_ROOT_UNREADABLE,
        format!("Can't list files: {cause}"),
    )
}

/// The OS error number behind a walk failure. The `io::Error` the walker
/// hands out wraps `walkdir`'s error (whose text holds the path); the
/// original error is its source.
fn os_error_code(error: &std::io::Error) -> Option<i32> {
    error.raw_os_error().or_else(|| {
        let source = std::error::Error::source(error.get_ref()?)?;
        source.downcast_ref::<std::io::Error>()?.raw_os_error()
    })
}

#[cfg(test)]
pub(super) mod tests {
    use std::path::{Path, PathBuf};

    use super::*;

    /// The relative paths a full walk lists (sorted), and what it left out.
    fn walk(root: &Path) -> Result<(Vec<String>, ListingGaps), AppError> {
        let mut listing = Listing::new(root);
        let mut paths = Vec::new();
        for entry in listing.by_ref() {
            let entry = entry?;
            let relative = entry.path().strip_prefix(root).unwrap();
            if !relative.as_os_str().is_empty() {
                paths.push(relative.to_string_lossy().into_owned());
            }
        }
        paths.sort();
        Ok((paths, listing.finish()))
    }

    fn gaps(skipped_entries: u32, invalid_ignore_rules: u32) -> ListingGaps {
        ListingGaps {
            skipped_entries,
            invalid_ignore_rules,
        }
    }

    fn write(root: &Path, relative: &str) {
        let path = root.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "x").unwrap();
    }

    fn canonical_tempdir() -> (tempfile::TempDir, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        (tmp, root)
    }

    /// A walk failure at `depth`, the way `ignore` builds one from walkdir's.
    fn walk_failure(depth: usize, io: std::io::Error) -> ignore::Error {
        ignore::Error::WithDepth {
            depth,
            err: Box::new(ignore::Error::Io(io)),
        }
    }

    /// Sets a directory's mode to `000` and back to `755` on drop, so the
    /// tempdir can be removed even when an assertion fails first.
    #[cfg(unix)]
    pub(in crate::domain::editor::file_search) struct Locked(PathBuf);

    #[cfg(unix)]
    impl Locked {
        /// `None` when this process reads a `000` directory or file anyway
        /// (root, `CAP_DAC_READ_SEARCH`): the failure under test cannot happen.
        pub(in crate::domain::editor::file_search) fn new(path: &Path) -> Option<Self> {
            use std::os::unix::fs::PermissionsExt;
            let is_dir = path.is_dir();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
            let locked = Self(path.to_path_buf());
            let readable = if is_dir {
                std::fs::read_dir(path).is_ok()
            } else {
                std::fs::File::open(path).is_ok()
            };
            if readable {
                eprintln!("skipped: {} stays readable at mode 000", path.display());
                return None;
            }
            Some(locked)
        }
    }

    #[cfg(unix)]
    impl Drop for Locked {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            // No panic here: a drop during unwinding would abort the run.
            if let Err(error) =
                std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755))
            {
                eprintln!("couldn't restore {}: {error}", self.0.display());
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_unlistable_subdirectory_is_skipped_and_counted_while_the_rest_is_listed() {
        let (_tmp, root) = canonical_tempdir();
        write(&root, "src/app.ts");
        write(&root, "locked/secret.ts");
        write(&root, "z-after/late.ts");
        let Some(_locked) = Locked::new(&root.join("locked")) else {
            return;
        };

        let (paths, gaps_found) = walk(&root).unwrap();

        assert_eq!(
            paths,
            ["locked", "src", "src/app.ts", "z-after", "z-after/late.ts"]
        );
        assert_eq!(gaps_found, gaps(1, 0));
    }

    /// An entry deleted between its directory's listing and its own read is
    /// not missing from anything: it is dropped without being counted.
    #[test]
    fn an_entry_removed_mid_walk_is_not_counted_as_skipped() {
        let (_tmp, root) = canonical_tempdir();
        let mut listing = Listing::new(&root);

        listing.count_entry_failure(&walk_failure(2, ErrorKind::NotFound.into()));
        listing.count_entry_failure(&walk_failure(1, ErrorKind::PermissionDenied.into()));

        assert_eq!(listing.vanished_entries, 1);
        assert_eq!(listing.finish(), gaps(1, 0));
    }

    /// An ignore-file line the matcher cannot parse leaves nothing out (the
    /// file's other lines still apply); each such line is counted so the user
    /// learns some ignored files may show.
    #[test]
    fn a_nested_gitignore_with_invalid_globs_keeps_its_other_rules_and_counts_each_line() {
        let (_tmp, root) = canonical_tempdir();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        write(&root, "pkg/keep.ts");
        write(&root, "pkg/drop.log");
        std::fs::write(root.join("pkg/.gitignore"), "{unclosed\n*.log\n{again\n").unwrap();

        let (paths, gaps_found) = walk(&root).unwrap();

        assert_eq!(paths, ["pkg", "pkg/.gitignore", "pkg/keep.ts"]);
        assert_eq!(gaps_found, gaps(0, 2));
    }

    /// A broken `.gitignore` above the project is yielded as an error item
    /// before any entry: it used to fail the whole search. It is counted only
    /// when the walker applies it: inside the project's repository.
    #[test]
    fn a_parent_folders_broken_gitignore_never_stops_the_walk_and_counts_only_when_applied() {
        // The parent's repository holds the project; the project's own one
        // stops at the project, even with another repository above it.
        let cases: [(&[&str], u32); 3] = [(&[""], 1), (&["project"], 0), (&["", "project"], 0)];
        for (repositories, counted) in cases {
            let (_tmp, parent) = canonical_tempdir();
            std::fs::write(parent.join(".gitignore"), "{unclosed\n").unwrap();
            let root = parent.join("project");
            write(&root, "src/app.ts");
            for repository in repositories {
                std::fs::create_dir_all(parent.join(repository).join(".git")).unwrap();
            }

            let (paths, gaps_found) = walk(&root).unwrap();

            assert_eq!(
                paths,
                ["src", "src/app.ts"],
                "repositories at {repositories:?}"
            );
            assert_eq!(
                gaps_found,
                gaps(0, counted),
                "repositories at {repositories:?}"
            );
        }
    }

    /// Outside any repository the walker applies no `.gitignore`, so a
    /// broken one (a stray `~/.gitignore`) is not counted.
    #[test]
    fn a_broken_gitignore_outside_any_repository_is_not_counted() {
        let (_tmp, parent) = canonical_tempdir();
        if nearest_repository(&parent).is_some() {
            eprintln!(
                "skipped: the temp dir {} is inside a repository",
                parent.display()
            );
            return;
        }
        std::fs::write(parent.join(".gitignore"), "{unclosed\n").unwrap();
        let root = parent.join("project");
        write(&root, "src/app.ts");
        std::fs::write(root.join(".gitignore"), "{again\n").unwrap();

        let (paths, gaps_found) = walk(&root).unwrap();

        assert_eq!(paths, [".gitignore", "src", "src/app.ts"]);
        assert_eq!(gaps_found, gaps(0, 0));
    }

    /// A repository nested in a project that is none: only its own
    /// `.gitignore` is applied, so only its broken line counts.
    #[test]
    fn only_the_nested_repositorys_broken_gitignore_counts_in_a_project_outside_any() {
        let (_tmp, root) = canonical_tempdir();
        if nearest_repository(&root).is_some() {
            eprintln!(
                "skipped: the temp dir {} is inside a repository",
                root.display()
            );
            return;
        }
        std::fs::create_dir_all(root.join("sub/.git")).unwrap();
        write(&root, "sub/app.ts");
        std::fs::write(root.join(".gitignore"), "{unclosed\n").unwrap();
        std::fs::write(root.join("sub/.gitignore"), "{again\n").unwrap();

        let (paths, gaps_found) = walk(&root).unwrap();

        assert_eq!(paths, [".gitignore", "sub", "sub/.gitignore", "sub/app.ts"]);
        assert_eq!(gaps_found, gaps(0, 1));
    }

    /// A worktree or submodule `.git` file the walker can't read only hides
    /// its `info/exclude`: no pattern was invalid, nothing is counted.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_git_link_file_is_not_an_invalid_rule() {
        let (_tmp, root) = canonical_tempdir();
        std::fs::create_dir_all(root.join(".git")).unwrap();
        write(&root, "sub/app.ts");
        std::fs::write(root.join("sub/.git"), "gitdir: ../.git/modules/sub\n").unwrap();
        let Some(_locked) = Locked::new(&root.join("sub/.git")) else {
            return;
        };

        let (paths, gaps_found) = walk(&root).unwrap();

        assert_eq!(paths, ["sub", "sub/app.ts"]);
        assert_eq!(gaps_found, gaps(0, 0));
    }

    #[test]
    fn a_missing_root_is_a_coded_error_that_names_no_path() {
        let (_tmp, parent) = canonical_tempdir();
        let root = parent.join("gone");

        match walk(&root).unwrap_err() {
            AppError::Coded {
                status,
                code,
                message,
            } => {
                assert_eq!(status, StatusCode::CONFLICT);
                assert_eq!(code, FILE_SEARCH_ROOT_UNREADABLE);
                assert_eq!(
                    message,
                    "Can't list files: the project folder no longer exists"
                );
            }
            other => panic!("expected a coded error, got {other:?}"),
        }
    }

    #[test]
    fn a_root_that_is_no_longer_a_folder_is_a_coded_error() {
        let error = root_failure(&walk_failure(0, ErrorKind::NotADirectory.into()));

        assert_eq!(error.code(), FILE_SEARCH_ROOT_UNREADABLE);
        assert_eq!(
            error.to_string(),
            "Can't list files: the project path is no longer a folder"
        );
    }

    /// Too many open files or a disk error is the service's own failure:
    /// still reported, with neither the path nor a guessed cause.
    #[cfg(unix)]
    #[test]
    fn any_other_root_failure_is_internal_and_names_no_path() {
        for errno in [libc::EMFILE, libc::ENFILE, libc::EIO] {
            let os = std::io::Error::from_raw_os_error(errno);
            let wrapped = std::io::Error::new(os.kind(), WalkdirLike(os));

            let error = root_failure(&walk_failure(0, wrapped));

            assert_eq!(error.code(), "INTERNAL_ERROR");
            let detail = error.to_string();
            assert!(
                detail.contains(&format!("os error Some({errno})")),
                "{detail}"
            );
            assert!(!detail.contains("/secret/path"), "{detail}");
        }
    }

    /// Stands in for `walkdir::Error`: its text holds the path, its source is
    /// the OS error.
    #[derive(Debug)]
    struct WalkdirLike(std::io::Error);

    impl std::fmt::Display for WalkdirLike {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            write!(f, "IO error for operation on /secret/path: {}", self.0)
        }
    }

    impl std::error::Error for WalkdirLike {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            Some(&self.0)
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_unlistable_root_is_a_coded_permission_error() {
        let (_tmp, parent) = canonical_tempdir();
        let root = parent.join("project");
        write(&root, "src/app.ts");
        let Some(_locked) = Locked::new(&root) else {
            return;
        };

        let error = walk(&root).unwrap_err();

        assert_eq!(error.code(), FILE_SEARCH_ROOT_UNREADABLE);
        assert_eq!(
            error.to_string(),
            "Can't list files: permission to read the project folder was denied"
        );
    }
}
