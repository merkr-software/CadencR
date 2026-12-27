//! Matching and ranking of the relative paths the walk found.

use std::cmp::Reverse;
use std::collections::HashSet;
use std::time::SystemTime;

use nucleo_matcher::pattern::{CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};

/// A file match result with path and matched character positions.
pub struct FileMatch {
    pub path: String,
    pub positions: Vec<u32>,
    /// True when the entry is a directory (only emitted when the caller
    /// opts in via `include_dirs`).
    pub is_dir: bool,
}

/// The recent list uses the dates collected during the walk.
pub(super) struct RecentFile {
    pub(super) path: String,
    pub(super) modified: SystemTime,
    pub(super) is_dir: bool,
}

/// Entries with the same modification time keep the order they are given in.
pub(super) fn recent(mut entries: Vec<RecentFile>, limit: usize) -> Vec<FileMatch> {
    entries.sort_by_key(|entry| Reverse(entry.modified));
    entries.truncate(limit);
    entries
        .into_iter()
        .map(|entry| FileMatch {
            path: entry.path,
            positions: vec![],
            is_dir: entry.is_dir,
        })
        .collect()
}

/// A fuzzy candidate can ask for its own date, never for another path.
/// Keep both the path and the caller's lookup private and inseparable.
#[derive(bon::Builder)]
pub(super) struct Candidate<'a> {
    path: String,
    is_dir: bool,
    lookup: &'a dyn Fn(&str) -> SystemTime,
}

impl Candidate<'_> {
    fn path(&self) -> &str {
        &self.path
    }

    fn modified(&self) -> SystemTime {
        (self.lookup)(&self.path)
    }

    fn into_match(self, positions: Vec<u32>) -> FileMatch {
        FileMatch {
            path: self.path,
            positions,
            is_dir: self.is_dir,
        }
    }
}

struct Scored<'a> {
    candidate: Candidate<'a>,
    score: u32,
    positions: Vec<u32>,
}

/// One query spans both the normal walk and the supplemental env files.
pub(super) struct FuzzySearch<'a> {
    query: &'a str,
    pattern: Pattern,
    matcher: Matcher,
    buf: Vec<char>,
    seen: HashSet<String>,
    scored: Vec<Scored<'a>>,
}

impl<'a> FuzzySearch<'a> {
    pub(super) fn new(query: &'a str) -> Self {
        Self {
            query,
            pattern: Pattern::parse(query, CaseMatching::Smart, Normalization::Smart),
            matcher: Matcher::new(Config::DEFAULT),
            buf: Vec::new(),
            seen: HashSet::new(),
            scored: Vec::new(),
        }
    }

    pub(super) fn push(&mut self, candidate: Candidate<'a>) {
        let haystack = Utf32Str::new(candidate.path(), &mut self.buf);
        let mut positions = Vec::new();
        if let Some(score) = self
            .pattern
            .indices(haystack, &mut self.matcher, &mut positions)
        {
            // The env pass can repeat a path. Only retain names that matched.
            if !self.seen.insert(candidate.path().to_owned()) {
                return;
            }
            self.scored.push(Scored {
                candidate,
                score,
                positions,
            });
        }
    }

    pub(super) fn finish(mut self, limit: usize) -> Vec<FileMatch> {
        // Release duplicate path storage before allocating the sort keys.
        drop(self.seen);
        rank_matches(self.query, &mut self.scored);
        self.scored.truncate(limit);
        self.scored
            .into_iter()
            .map(|entry| entry.candidate.into_match(entry.positions))
            .collect()
    }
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
fn rank_matches(query: &str, scored: &mut [Scored<'_>]) {
    let query = query.trim().to_lowercase();
    scored.sort_by_cached_key(|entry| {
        let path = entry.candidate.path();
        (name_bucket(path, &query), Reverse(entry.score), path.len())
    });
    let window = scored.len().min(RECENCY_WINDOW);
    scored[..window].sort_by_cached_key(|entry| {
        let path = entry.candidate.path();
        (
            name_bucket(path, &query),
            Reverse(entry.score),
            Reverse(entry.candidate.modified()),
            path.len(),
        )
    });
}

#[cfg(test)]
mod tests {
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

    // Exercise the same entry point that finishes a real fuzzy query, including
    // the final truncation. All names match the same prefix at offset zero and
    // have equal length. Reverse order makes a lexical tiebreaker observable.
    #[test]
    fn recency_only_reorders_the_first_200_before_truncation() {
        use std::cell::RefCell;
        use std::time::Duration;

        let reads = RefCell::new(Vec::new());
        let modified = |path: &str| {
            reads.borrow_mut().push(path.to_owned());
            let seconds = match path {
                "report-002.rs" => 2, // 200th in the original order
                "report-001.rs" => 3, // 201st, even newer but outside the window
                _ => 1,
            };
            SystemTime::UNIX_EPOCH + Duration::from_secs(seconds)
        };

        let mut search = FuzzySearch::new("report");
        for i in (0..202).rev() {
            let path = format!("report-{i:03}.rs");
            search.push(
                Candidate::builder()
                    .path(path)
                    .is_dir(false)
                    .lookup(&modified)
                    .build(),
            );
        }
        assert_eq!(search.scored.len(), 202);
        assert!(search
            .scored
            .iter()
            .all(|m| m.score == search.scored[0].score));
        let results = search.finish(3);
        let paths: Vec<_> = results.iter().map(|m| m.path.as_str()).collect();
        assert_eq!(paths, ["report-002.rs", "report-201.rs", "report-200.rs"]);

        let mut reads = reads.into_inner();
        reads.sort();
        let expected: Vec<_> = (2..202).map(|i| format!("report-{i:03}.rs")).collect();
        assert_eq!(reads, expected);
    }

    #[test]
    fn recent_keeps_the_given_order_when_dates_tie() {
        use std::time::Duration;
        let files = [("z", 1, true), ("a", 1, false), ("b", 2, false)]
            .into_iter()
            .map(|(path, seconds, is_dir)| RecentFile {
                path: path.into(),
                modified: SystemTime::UNIX_EPOCH + Duration::from_secs(seconds),
                is_dir,
            })
            .collect();
        let results = recent(files, 2);
        assert_eq!(
            results.iter().map(|m| m.path.as_str()).collect::<Vec<_>>(),
            ["b", "z"]
        );
        assert!(results[1].is_dir);
        assert!(results.iter().all(|m| m.positions.is_empty()));
    }
}
