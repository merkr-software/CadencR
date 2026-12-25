//! Single record decoder for both file listings and the live summary. File
//! rows borrow the command output.
//! Format reference: <https://git-scm.com/docs/git-status>.

use crate::domain::git::models::{ConflictKind, FileStageState};

/// A changed path, with the original name and score for a rename or copy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::domain::git) struct StatusEntry<'a> {
    pub(in crate::domain::git) path: &'a str,
    pub(in crate::domain::git) old_path: Option<&'a str>,
    pub(in crate::domain::git) status_code: &'a str,
    pub(in crate::domain::git) change_kind: &'static str,
    pub(in crate::domain::git) stage_state: FileStageState,
    pub(in crate::domain::git) conflict_kind: Option<ConflictKind>,
}

impl<'a> StatusEntry<'a> {
    pub(in crate::domain::git) fn untracked(path: &'a str) -> Self {
        Self {
            path,
            old_path: None,
            status_code: "A",
            change_kind: "untracked",
            stage_state: FileStageState::Untracked,
            conflict_kind: None,
        }
    }
}

/// File rows borrow paths and rename/copy scores from Git's output.
pub(in crate::domain::git) fn parse_porcelain_v2_entries(output: &str) -> Vec<StatusEntry<'_>> {
    let mut out = Vec::new();
    visit_porcelain_v2_records(output, |record, format| {
        if let Some(entry) = decode_porcelain_v2_record(record, format) {
            out.push(entry);
        }
    });
    out
}

#[derive(Clone, Copy)]
pub(super) enum Format<'a> {
    Line,
    Nul { old_path: Option<&'a str> },
}

pub(super) fn visit_porcelain_v2_records<'a>(
    output: &'a str,
    mut visit: impl FnMut(&'a str, Format<'a>),
) {
    if output.contains('\0') {
        let mut records = output.split_terminator('\0');
        while let Some(record) = records.next() {
            let old_path = record.starts_with("2 ").then(|| records.next()).flatten();
            visit(record, Format::Nul { old_path });
        }
    } else {
        for record in output.lines() {
            visit(record, Format::Line);
        }
    }
}

pub(super) fn decode_porcelain_v2_record<'a>(
    record: &'a str,
    format: Format<'a>,
) -> Option<StatusEntry<'a>> {
    if let Some(path) = record.strip_prefix("? ") {
        return Some(StatusEntry::untracked(path));
    }
    if let Some(rest) = record.strip_prefix("1 ") {
        return decode_changed_entry(rest, false, format);
    }
    if let Some(rest) = record.strip_prefix("2 ") {
        return decode_changed_entry(rest, true, format);
    }
    let rest = record.strip_prefix("u ")?;
    // Unmerged: u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>.
    let (_, path) = metadata_and_path(rest, 9, format)?;
    let xy = rest.get(..2)?;
    Some(StatusEntry {
        path,
        old_path: None,
        status_code: xy,
        change_kind: "modified",
        stage_state: FileStageState::Conflicted,
        conflict_kind: parse_conflict_kind(xy),
    })
}

/// Map a porcelain v2 XY pair to (change_kind, stage_state). For ordinary `1`/`2`
/// rows, X is the index side (staged) and Y is the worktree side (unstaged);
/// in v2 the unchanged side is `.`, not space.
fn classify_xy(x: char, y: char) -> (&'static str, FileStageState) {
    let staged = x != '.';
    let stage_state = FileStageState::from_xy(x, y);
    let kind_letter = if staged { x } else { y };
    let change_kind = match kind_letter {
        'A' => "added",
        'M' => "modified",
        'D' => "deleted",
        'R' | 'C' => "renamed",
        _ => "modified",
    };
    (change_kind, stage_state)
}

/// Format reference for ordinary changed entries:
///   `1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>`
/// Renamed/copied entries add a `<X><score>` field and a tab-separated
/// `<path>\t<orig_path>` tail:
///   `2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\t<orig>`
/// With `-z`, the original name follows as a separate NUL-delimited field
/// and tabs in either name are ordinary path characters.
fn decode_changed_entry<'a>(
    rest: &'a str,
    renamed: bool,
    format: Format<'a>,
) -> Option<StatusEntry<'a>> {
    let mut chars = rest.chars();
    let x = chars.next().unwrap_or('.');
    let y = chars.next().unwrap_or('.');
    let (change_kind, stage_state) = classify_xy(x, y);
    let skip = if renamed { 8 } else { 7 };
    let (last_field, tail) = metadata_and_path(rest, skip, format)?;
    let (path, old_path) = if renamed {
        match format {
            Format::Nul {
                old_path: Some(old),
            } => (tail, Some(old)),
            Format::Line | Format::Nul { old_path: None } => tail
                .split_once('\t')
                .map_or((tail, None), |(path, old)| (path, Some(old))),
        }
    } else {
        (tail, None)
    };
    if path.is_empty() {
        return None;
    }
    let status_code = if renamed {
        last_field
    } else if x != '.' {
        rest.get(..1).unwrap_or("M")
    } else {
        rest.get(1..2).unwrap_or("M")
    };
    Some(StatusEntry {
        path,
        old_path,
        status_code,
        change_kind,
        stage_state,
        conflict_kind: None,
    })
}

/// Return the last metadata field (the score on a rename or copy) and
/// the path tail. Only line-oriented output trims whitespace before a path.
/// In `-z`, everything after one separator is part of the verbatim name.
fn metadata_and_path<'a>(
    mut rest: &'a str,
    fields: usize,
    format: Format<'a>,
) -> Option<(&'a str, &'a str)> {
    for _ in 1..fields {
        rest = rest.trim_start().split_once(char::is_whitespace)?.1;
    }
    let (last, tail) = rest.trim_start().split_once(char::is_whitespace)?;
    let path = match format {
        Format::Line => tail.trim_start(),
        Format::Nul { .. } => tail,
    };
    (!path.is_empty()).then_some((last, path))
}

fn parse_conflict_kind(xy: &str) -> Option<ConflictKind> {
    match xy {
        "DD" => Some(ConflictKind::Dd),
        "AU" => Some(ConflictKind::Au),
        "UD" => Some(ConflictKind::Ud),
        "UA" => Some(ConflictKind::Ua),
        "DU" => Some(ConflictKind::Du),
        "AA" => Some(ConflictKind::Aa),
        "UU" => Some(ConflictKind::Uu),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::git::porcelain::parse_porcelain_v2;

    #[test]
    fn nul_records_keep_leading_whitespace_after_the_last_field() {
        let output = concat!(
            "1 .M N... 100644 100644 100644 a b leading.txt\0",
            "1 .M N... 100644 100644 100644 a b  leading.txt\0",
            "1 .M N... 100644 100644 100644 a b   leading.txt\0",
            "1 .M N... 100644 100644 100644 a b \tleading.txt\0",
            "2 R. N... 100644 100644 100644 a b R100  new\tname\0\t old\nname\0",
            "u UU N... 100644 100644 100644 100644 a b c \n conflict\0",
        );
        let rows = parse_porcelain_v2_entries(output);
        let paths: Vec<_> = rows.iter().map(|row| row.path).collect();
        assert_eq!(
            paths,
            [
                "leading.txt",
                " leading.txt",
                "  leading.txt",
                "\tleading.txt",
                " new\tname",
                "\n conflict"
            ]
        );
        assert_eq!(rows[4].old_path, Some("\t old\nname"));
        assert_eq!(rows[5].conflict_kind, Some(ConflictKind::Uu));
    }

    #[test]
    fn large_listing_borrows_names_and_counts_only_actual_records() {
        // A rename's original name can look like another status row or a header.
        let batch = concat!(
            "1 MM N... 100644 100644 100644 a b file\0",
            "2 R. N... 100644 100644 100644 a b R100 new\0? old\0",
            "2 C. N... 100644 100644 100644 a b C090 copy\0# branch.head wrong\0",
            "? untracked\nname\0",
        );
        let mut output = String::from("# branch.head main\0");
        for _ in 0..10_000 {
            output.push_str(batch);
        }
        let summary = parse_porcelain_v2(&output);
        assert_eq!(summary.current_branch, "main");
        assert_eq!(summary.staged_count, 30_000);
        assert_eq!(summary.unstaged_count, 10_000);
        assert_eq!(summary.untracked_count, 10_000);

        let rows = parse_porcelain_v2_entries(&output);
        assert_eq!(rows.len(), 40_000);
        assert_eq!(
            (rows[1].path, rows[1].old_path, rows[1].status_code),
            ("new", Some("? old"), "R100")
        );
        assert_eq!(
            (rows[2].path, rows[2].old_path, rows[2].status_code),
            ("copy", Some("# branch.head wrong"), "C090")
        );
        let source = output.as_bytes().as_ptr_range();
        for row in rows {
            assert!(source.contains(&row.path.as_ptr()));
            if let Some(old) = row.old_path {
                assert!(source.contains(&old.as_ptr()));
                assert!(source.contains(&row.status_code.as_ptr()));
            }
        }
    }

    #[test]
    fn conflicts_count_distinct_verbatim_paths() {
        let summary = parse_porcelain_v2(concat!(
            "u UU N... 100644 100644 100644 100644 a b c file\0",
            "u UU N... 100644 100644 100644 100644 a b c  file\0",
            "u UU N... 100644 100644 100644 100644 a b c  file\0",
        ));
        assert_eq!(summary.conflict_count, 2);
    }

    #[test]
    fn missing_paths_are_ignored() {
        let output = concat!(
            "1 M. N... 100644 100644 100644 a b \0",
            "u UU N... 100644 100644 100644 100644 a b c\0",
            "2 R. N... 100644 100644 100644 a b R100 \0old\0",
        );
        assert!(parse_porcelain_v2_entries(output).is_empty());
    }

    #[test]
    fn keeps_legacy_separators_and_rename_fallbacks() {
        let line = "2 R. N... 100644 100644 100644 a b R100   new\told\n";
        let rows = parse_porcelain_v2_entries(line);
        assert_eq!((rows[0].path, rows[0].old_path), ("new", Some("old")));

        let output = concat!(
            "2 R.  N... 100644 100644 100644 a b R100 new\0\0",
            "2 R. N... 100644 100644 100644 a b R100 other\0",
        );
        let rows = parse_porcelain_v2_entries(output);
        assert_eq!((rows[0].path, rows[0].old_path), ("new", Some("")));
        assert_eq!((rows[1].path, rows[1].old_path), ("other", None));
    }
}
