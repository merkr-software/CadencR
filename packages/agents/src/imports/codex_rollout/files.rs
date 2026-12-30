//! Finding rollout files, and reading their lines whether compressed or not.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::ops::ControlFlow;
use std::path::{Path, PathBuf};

const PREFIX: &str = "rollout-";
const PLAIN: &str = ".jsonl";
const COMPRESSED: &str = ".jsonl.zst";
/// `2026-05-27T12-00-00-`, between the prefix and the thread id.
const TIMESTAMP_LEN: usize = 20;

/// A rollout, named after the thread it belongs to. A thread that was
/// reverted goes on in a file of its own, whose name adds a segment id.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct RolloutFile {
    pub path: PathBuf,
    timestamp: String,
    pub thread_id: String,
    segment: Option<String>,
}

impl RolloutFile {
    fn parse(path: PathBuf) -> Option<Self> {
        let name = path.file_name()?.to_str()?.strip_prefix(PREFIX)?;
        let stem = name
            .strip_suffix(COMPRESSED)
            .or_else(|| name.strip_suffix(PLAIN))?;
        let (timestamp, id) = stem.split_at_checked(TIMESTAMP_LEN)?;
        let (thread_id, segment) = match id.split_once('_') {
            Some((thread, segment)) => (thread, Some(segment.to_owned())),
            None => (id, None),
        };
        if thread_id.is_empty() {
            return None;
        }
        Some(Self {
            timestamp: timestamp.to_owned(),
            thread_id: thread_id.to_owned(),
            segment,
            path: path.clone(),
        })
    }

    /// Orders the files of one thread: the newest one is its current state.
    /// A rollout being compressed exists twice; the plain one is complete.
    fn recency(&self) -> (&str, bool, bool) {
        let plain = !is_compressed(&self.path);
        (&self.timestamp, self.segment.is_some(), plain)
    }
}

/// Every rollout of a Codex home, by thread.
pub(super) struct RolloutIndex {
    threads: HashMap<String, Vec<RolloutFile>>,
}

impl RolloutIndex {
    pub fn read(root: &Path) -> std::io::Result<Self> {
        let mut threads: HashMap<String, Vec<RolloutFile>> = HashMap::new();
        for file in rollout_paths(root)?
            .into_iter()
            .filter_map(RolloutFile::parse)
        {
            threads
                .entry(file.thread_id.clone())
                .or_default()
                .push(file);
        }
        Ok(Self { threads })
    }

    /// The current file of each thread.
    pub fn current(&self) -> Vec<&RolloutFile> {
        self.threads
            .values()
            .filter_map(|files| files.iter().max_by(|a, b| a.recency().cmp(&b.recency())))
            .collect()
    }

    pub fn current_of(&self, thread_id: &str) -> Option<&RolloutFile> {
        self.threads
            .get(thread_id)?
            .iter()
            .max_by(|a, b| a.recency().cmp(&b.recency()))
    }

    /// The file a later one continues from, named by its segment id, or by
    /// its thread id when it is the thread's first.
    pub fn base(&self, id: &str) -> Option<&RolloutFile> {
        let first = self
            .threads
            .get(id)
            .and_then(|files| files.iter().find(|file| file.segment.is_none()));
        first.or_else(|| {
            self.threads
                .values()
                .flatten()
                .find(|file| file.segment.as_deref() == Some(id))
        })
    }
}

pub(super) fn is_compressed(path: &Path) -> bool {
    path.extension().is_some_and(|extension| extension == "zst")
}

pub(super) fn rollout_paths(root: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut out = Vec::new();
    collect_rollouts(root, &mut out)?;
    Ok(out)
}

fn collect_rollouts(dir: &Path, out: &mut Vec<PathBuf>) -> std::io::Result<()> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    for entry in entries {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        if file_type.is_dir() {
            collect_rollouts(&path, out)?;
        } else if file_type.is_file()
            && path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| {
                    name.starts_with(PREFIX)
                        && (name.ends_with(PLAIN) || name.ends_with(COMPRESSED))
                })
        {
            out.push(path);
        }
    }
    Ok(())
}

/// The content of a rollout, decompressed as it is read.
pub(super) fn open(path: &Path) -> std::io::Result<Box<dyn BufRead>> {
    let file = std::fs::File::open(path)?;
    if is_compressed(path) {
        return Ok(Box::new(BufReader::new(zstd::Decoder::new(file)?)));
    }
    Ok(Box::new(BufReader::new(file)))
}

/// Hand each non-empty line to `each` until it breaks or `limit` bytes were
/// read. True when the end of the file was reached.
pub(super) fn for_each_line(
    path: &Path,
    limit: Option<u64>,
    mut each: impl FnMut(&[u8]) -> ControlFlow<()>,
) -> std::io::Result<bool> {
    let mut reader = open(path)?.take(limit.unwrap_or(u64::MAX));
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader.read_until(b'\n', &mut line)? == 0 {
            return Ok(reader.limit() > 0);
        }
        let trimmed = line.trim_ascii();
        if !trimmed.is_empty() && each(trimmed).is_break() {
            return Ok(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn index(names: &[&str]) -> (tempfile::TempDir, RolloutIndex) {
        let root = tempfile::tempdir().unwrap();
        let day = root.path().join("2026/05/27");
        std::fs::create_dir_all(&day).unwrap();
        for name in names {
            std::fs::write(day.join(name), "").unwrap();
        }
        let index = RolloutIndex::read(root.path()).unwrap();
        (root, index)
    }

    fn name_of(file: &RolloutFile) -> &str {
        file.path.file_name().unwrap().to_str().unwrap()
    }

    #[test]
    fn a_thread_is_found_by_its_file_name_compressed_or_not() {
        let (_root, index) = index(&[
            "rollout-2026-05-27T12-00-00-aaa-1.jsonl",
            "rollout-2026-05-27T12-00-00-bbb-2.jsonl.zst",
            "notes.jsonl",
        ]);
        assert_eq!(index.current().len(), 2);
        assert!(index.current_of("aaa-1").is_some());
        assert!(index.current_of("bbb-2").is_some());
        assert!(index.current_of("bbb").is_none());
    }

    #[test]
    fn a_reverted_thread_lives_in_its_latest_segment() {
        let (_root, index) = index(&[
            "rollout-2026-05-27T12-00-00-aaa.jsonl.zst",
            "rollout-2026-05-28T12-00-00-aaa_seg1.jsonl.zst",
            "rollout-2026-05-29T12-00-00-aaa_seg2.jsonl",
        ]);
        assert_eq!(index.current().len(), 1);
        assert!(name_of(index.current_of("aaa").unwrap()).contains("seg2"));
        assert!(!name_of(index.base("aaa").unwrap()).contains("seg"));
        assert!(name_of(index.base("seg1").unwrap()).contains("seg1"));
        assert!(index.base("gone").is_none());
    }

    #[test]
    fn lines_read_the_same_from_a_compressed_file() {
        let dir = tempfile::tempdir().unwrap();
        let text = "one\n\ntwo\n";
        let plain = dir.path().join("a.jsonl");
        let packed = dir.path().join("a.jsonl.zst");
        std::fs::write(&plain, text).unwrap();
        std::fs::write(&packed, zstd::encode_all(text.as_bytes(), 0).unwrap()).unwrap();
        for path in [&plain, &packed] {
            let mut lines = Vec::new();
            let ended = for_each_line(path, None, |line| {
                lines.push(String::from_utf8(line.to_vec()).unwrap());
                ControlFlow::Continue(())
            })
            .unwrap();
            assert!(ended);
            assert_eq!(lines, ["one", "two"]);
        }
    }
}
