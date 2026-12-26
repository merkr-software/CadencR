//! One list of a session's files out of its transcript and Git's listings.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use super::transcript::Write;
use crate::domain::git::commands::ChangedPath;

/// What says the session changed a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Source {
    /// One of its edit tools wrote it.
    ToolCall,
    /// Committed on its branch, not in the target branch yet.
    Committed,
    /// Changed in the checkout, not committed.
    Uncommitted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Change {
    Added,
    Modified,
    Renamed,
    Deleted,
    /// Known from the transcript alone, which does not say whether the file
    /// existed.
    Written,
}

impl Change {
    /// From a `--name-status` or porcelain letter.
    fn from_status(status: &str) -> Self {
        match status.chars().next() {
            Some('A' | '?' | 'C') => Self::Added,
            Some('D') => Self::Deleted,
            Some('R') => Self::Renamed,
            _ => Self::Modified,
        }
    }
}

#[derive(Debug, Serialize)]
pub(super) struct FileReport {
    /// Relative to the checkout's root, absolute outside it.
    path: String,
    change: Change,
    #[serde(skip_serializing_if = "Option::is_none")]
    old_path: Option<String>,
    /// UTC. The last tool call that wrote it, else the file's own date while
    /// it is uncommitted.
    last_written_at: Option<String>,
    sources: Vec<Source>,
    /// `path` is a whole untracked folder, holding this many files.
    #[serde(skip_serializing_if = "Option::is_none")]
    folded_files: Option<u32>,
}

impl FileReport {
    /// Take over what was known of the file under its former name.
    fn follow(&mut self, former: Self) {
        for source in former.sources {
            if !self.sources.contains(&source) {
                self.sources.push(source);
            }
        }
        self.sources.sort();
        // A write under the new name came after the ones under the old.
        self.last_written_at = self.last_written_at.take().or(former.last_written_at);
    }
}

/// The spellings of the checkout's root a tool call may have used, and the
/// directory its relative paths start from.
pub(super) struct Roots {
    roots: Vec<PathBuf>,
    base: Option<PathBuf>,
}

impl Roots {
    pub(super) async fn of(root: Option<&Path>, cwd: Option<&Path>) -> Self {
        let mut roots: Vec<PathBuf> = root.map(Path::to_path_buf).into_iter().collect();
        if let Some(root) = root {
            // `/tmp` and `/private/tmp` on macOS. A root that is gone has no
            // other spelling to find.
            if let Ok(canonical) = tokio::fs::canonicalize(root).await {
                if canonical != root {
                    roots.push(canonical);
                }
            }
        }
        Self {
            roots,
            base: cwd.or(root).map(Path::to_path_buf),
        }
    }

    fn relative(&self, path: &str) -> String {
        let path = Path::new(path);
        let absolute = normalized(&match &self.base {
            Some(base) => base.join(path),
            None => path.to_path_buf(),
        });
        let inside = self
            .roots
            .iter()
            .find_map(|root| absolute.strip_prefix(root).ok());
        inside.unwrap_or(&absolute).to_string_lossy().into_owned()
    }
}

/// `path` without `.` and `..`. Lexical: the file may be gone.
fn normalized(path: &Path) -> PathBuf {
    let mut result = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                result.pop();
            }
            part => result.push(part),
        }
    }
    result
}

#[derive(Default)]
pub(super) struct ChangedFiles {
    files: BTreeMap<String, FileReport>,
    unattributed: BTreeSet<String>,
}

impl ChangedFiles {
    /// The files the transcript names.
    pub(super) fn written(roots: &Roots, writes: Vec<Write>) -> Self {
        let mut changed = Self::default();
        for Write { file, at, .. } in writes {
            let report = changed.entry(roots.relative(&file.path), Source::ToolCall);
            report.change = if file.removed {
                Change::Deleted
            } else {
                Change::Written
            };
            report.last_written_at = Some(at);
        }
        changed
    }

    /// `own`: every change of the checkout is the session's.
    pub(super) fn add_git(
        &mut self,
        committed: Vec<ChangedPath>,
        uncommitted: Vec<ChangedPath>,
        own: bool,
    ) {
        // A name a rename freed can be in use again: what is known of it is
        // about the new file.
        let reused: BTreeSet<String> = uncommitted
            .iter()
            .filter(|file| Change::from_status(&file.status) != Change::Deleted)
            .map(|file| file.path.clone())
            .collect();
        self.add(committed, Source::Committed, own, &reused);
        self.add(uncommitted, Source::Uncommitted, own, &reused);
    }

    fn add(
        &mut self,
        files: Vec<ChangedPath>,
        source: Source,
        own: bool,
        reused: &BTreeSet<String>,
    ) {
        for file in files {
            if file.folded_files.is_some() {
                self.add_folder(file, source, own);
                continue;
            }
            let former = file.old_path.as_ref().filter(|old| !reused.contains(*old));
            let known = |path: &String| self.files.contains_key(path);
            if !own && !known(&file.path) && !former.is_some_and(known) {
                self.unattributed.insert(file.path);
                continue;
            }
            let change = Change::from_status(&file.status);
            // Told by the renamed file's `old_path`, which takes over what is
            // known of the old name.
            let moved = former
                .filter(|_| change == Change::Renamed)
                .and_then(|old| self.files.remove(old));
            let first_name = moved.as_ref().and_then(|moved| moved.old_path.clone());
            let report = self.entry(file.path, source);
            if let Some(moved) = moved {
                report.follow(moved);
            }
            // A file the branch added is still new once edited again.
            let still_new = report.sources.contains(&Source::Committed)
                && report.change == Change::Added
                && change == Change::Modified;
            if !still_new {
                report.change = change;
            }
            if file.old_path.is_some() {
                report.old_path = first_name.or(file.old_path);
            }
        }
    }

    /// Git listed one row for a large untracked folder: the files the session
    /// wrote in it are known one by one, the rest only as the folder.
    fn add_folder(&mut self, folder: ChangedPath, source: Source, own: bool) {
        let mut written = 0;
        for (path, report) in &mut self.files {
            if path.starts_with(&folder.path) && report.change != Change::Deleted {
                report.change = Change::Added;
                report.sources.push(source);
                written += 1;
            }
        }
        if own {
            let report = self.entry(folder.path, source);
            report.change = Change::Added;
            report.folded_files = folder.folded_files;
        } else if written == 0 {
            self.unattributed.insert(folder.path);
        }
    }

    fn entry(&mut self, path: String, source: Source) -> &mut FileReport {
        let report = self
            .files
            .entry(path.clone())
            .or_insert_with(|| FileReport {
                path,
                change: Change::Written,
                old_path: None,
                last_written_at: None,
                sources: Vec::new(),
                folded_files: None,
            });
        if !report.sources.contains(&source) {
            report.sources.push(source);
        }
        report
    }

    /// Date the uncommitted files no tool call dates by their own mtime. One
    /// that is gone (deleted) stays undated.
    pub(super) async fn date_uncommitted(&mut self, root: &Path) {
        for report in self.files.values_mut() {
            if report.last_written_at.is_some() || !report.sources.contains(&Source::Uncommitted) {
                continue;
            }
            let modified = tokio::fs::symlink_metadata(root.join(&report.path))
                .await
                .and_then(|metadata| metadata.modified());
            if let Ok(modified) = modified {
                let modified = chrono::DateTime::<chrono::Utc>::from(modified);
                // The transcript's own format.
                report.last_written_at = Some(modified.format("%Y-%m-%d %H:%M:%S").to_string());
            }
        }
    }

    /// The files by path, and how many others the checkout holds.
    pub(super) fn into_reports(self) -> (Vec<FileReport>, usize) {
        (self.files.into_values().collect(), self.unattributed.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::adapter::WrittenPath;

    #[tokio::test]
    async fn a_folded_folder_does_not_bring_back_a_deleted_file() {
        let roots = Roots::of(Some(Path::new("/w")), None).await;
        let write = |path: &str, removed| {
            let path = path.to_string();
            let at = "2026-01-01 10:00:00".to_string();
            Write::new(1, WrittenPath { path, removed }, at)
        };
        let writes = vec![write("out/kept.txt", false), write("out/gone.txt", true)];
        let mut changed = ChangedFiles::written(&roots, writes);
        let folder = ChangedPath {
            path: "out/".into(),
            status: "A".into(),
            old_path: None,
            folded_files: Some(3_000),
        };
        changed.add_git(Vec::new(), vec![folder], true);

        let (files, _) = changed.into_reports();
        let changes: Vec<_> = files
            .iter()
            .map(|file| (file.path.as_str(), file.change, file.folded_files))
            .collect();
        assert_eq!(
            changes,
            [
                ("out/", Change::Added, Some(3_000)),
                ("out/gone.txt", Change::Deleted, None),
                ("out/kept.txt", Change::Added, None),
            ]
        );
    }
}
