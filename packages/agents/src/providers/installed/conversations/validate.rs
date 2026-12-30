//! Rules every listed conversation obeys, whichever source printed it.

use std::path::{Path, PathBuf};

use chrono::DateTime;

const MAX_SESSION_ID_BYTES: usize = 512;
const MAX_NAME_BYTES: usize = 256;
const MAX_TITLE_CHARS: usize = 500;
pub(super) const MAX_CONVERSATIONS: usize = 20_000;

/// The directories one listing covers.
pub(super) struct RequestedDirectories(Vec<(PathBuf, Option<PathBuf>)>);

impl RequestedDirectories {
    pub(super) fn new(directories: &[PathBuf]) -> Self {
        let resolved = |path: &PathBuf| (path.clone(), std::fs::canonicalize(path).ok());
        Self(directories.iter().map(resolved).collect())
    }

    /// The requested directory `cwd` names, itself or through a symbolic link
    /// (`/tmp` on macOS). A subdirectory is another folder.
    pub(super) fn matching(&self, cwd: &Path) -> Option<&Path> {
        if let Some((path, _)) = self.0.iter().find(|(path, _)| path == cwd) {
            return Some(path);
        }
        let resolved = std::fs::canonicalize(cwd).ok()?;
        self.0
            .iter()
            .find(|(_, canonical)| canonical.as_ref() == Some(&resolved))
            .map(|(path, _)| path.as_path())
    }
}

/// Opaque to the host, but it reaches a command line and the database.
pub(super) fn session_id(id: &str) -> Result<(), String> {
    let valid = (1..=MAX_SESSION_ID_BYTES).contains(&id.len())
        && id.trim() == id
        && !id.chars().any(char::is_control);
    if valid {
        return Ok(());
    }
    Err(format!(
        "session id must be 1-{MAX_SESSION_ID_BYTES} bytes, trimmed, without control characters"
    ))
}

/// A model or branch name.
pub(super) fn name(field: &str, value: &str) -> Result<(), String> {
    let valid = (1..=MAX_NAME_BYTES).contains(&value.len()) && !value.chars().any(char::is_control);
    if valid {
        return Ok(());
    }
    Err(format!(
        "`{field}` must be 1-{MAX_NAME_BYTES} bytes without control characters"
    ))
}

pub(super) fn date(field: &str, value: &str) -> Result<(), String> {
    DateTime::parse_from_rfc3339(value)
        .map(drop)
        .map_err(|_| format!("`{field}` is not an RFC 3339 date"))
}

/// A title is display text, often the first prompt: made one short line
/// rather than refused.
pub(super) fn title(title: Option<String>) -> Option<String> {
    let title = title?;
    let line: String = title
        .split(|ch: char| ch.is_whitespace() || ch.is_control())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_TITLE_CHARS)
        .collect();
    (!line.is_empty()).then_some(line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_names_are_bounded_printable_text() {
        session_id("0b9f-41").unwrap();
        session_id("-starts-like-a-flag").unwrap();
        for id in ["", " a", "a\n", "a\0b", &"x".repeat(513)] {
            assert!(session_id(id).is_err(), "{id:?}");
        }
        name("branch", "feature/a").unwrap();
        assert!(name("branch", "").is_err());
        assert!(name("model", "a\u{1b}[0m").is_err());
        date("updated_at", "2026-12-29T10:00:00.123+01:00").unwrap();
        assert!(date("updated_at", "2026-12-29 10:00:00").is_err());
    }

    #[test]
    fn titles_become_one_short_line() {
        assert_eq!(
            title(Some("  Fix\n\tthe\u{7} bug ".into())).as_deref(),
            Some("Fix the bug")
        );
        assert_eq!(title(Some(" \n".into())), None);
        assert_eq!(title(Some("é".repeat(600))).unwrap().chars().count(), 500);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_names_its_directory_and_a_subdirectory_does_not() {
        let root = tempfile::tempdir().unwrap();
        let real = root.path().join("real");
        std::fs::create_dir_all(real.join("sub")).unwrap();
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let requested = RequestedDirectories::new(std::slice::from_ref(&link));
        assert_eq!(requested.matching(&link), Some(link.as_path()));
        assert_eq!(requested.matching(&real), Some(link.as_path()));
        assert_eq!(requested.matching(&real.join("sub")), None);
        assert_eq!(requested.matching(Path::new("/nonexistent/x")), None);
    }
}
