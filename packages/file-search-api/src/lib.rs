//! Editor file-name search over relative paths supplied by the host.

use std::time::SystemTime;

/// A file match result with path and matched character positions.
pub struct FileMatch {
    pub path: String,
    pub positions: Vec<u32>,
    /// True when the entry is a directory (only emitted when the caller
    /// opts in via `include_dirs`).
    pub is_dir: bool,
}

/// The recent list uses the dates the host collected during the walk.
pub struct RecentFile {
    pub path: String,
    pub modified: SystemTime,
    pub is_dir: bool,
}

/// A fuzzy candidate can ask for its own date, never for another path.
/// Keep both the path and the host's lookup private and inseparable.
#[derive(bon::Builder)]
pub struct Candidate<'a> {
    path: String,
    is_dir: bool,
    lookup: &'a dyn Fn(&str) -> SystemTime,
}

impl Candidate<'_> {
    pub fn path(&self) -> &str {
        &self.path
    }

    pub fn modified(&self) -> SystemTime {
        (self.lookup)(&self.path)
    }

    pub fn into_match(self, positions: Vec<u32>) -> FileMatch {
        FileMatch {
            path: self.path,
            positions,
            is_dir: self.is_dir,
        }
    }
}

/// One query spans both the normal walk and the supplemental env files.
pub trait FuzzySearch<'a> {
    fn push(&mut self, candidate: Candidate<'a>);
    fn finish(self: Box<Self>, limit: usize) -> Vec<FileMatch>;
}
