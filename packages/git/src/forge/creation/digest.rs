//! The changes of a branch, cut down to what a model needs to describe them.
//!
//! Only what the branch commits and its target lacks is read: never the
//! worktree. Files that hold secrets, and files Git was told to ignore, are
//! named without their content, and what looks like a credential is masked.

use std::path::Path;

use tracing::warn;

use super::branch::{base_revision, commits, head_branch, target_name};
use super::text::BranchCommit;
use super::{plan::origin, template};
use crate::error::AppError;
use crate::shared::git_cli::{
    bytes_to_string_lossy, run_git_background, run_git_background_bounded,
    run_git_probe_background_with_stdin, BoundedGitOutput,
};
use crate::shared::git_z;
use crate::state::GitState;

mod redact;
mod sensitive;

use self::redact::{redact, redact_settings};
use self::sensitive::{is_generated, is_sensitive, is_settings};

/// Commits quoted with their message; the others are only counted.
const MAX_COMMITS: usize = 50;
const MAX_COMMIT_BODY_CHARS: usize = 1_000;

/// Files listed by name. A larger change is described by its commits.
const MAX_FILES: usize = 200;
/// Files whose content is read.
const MAX_DIFFED_FILES: usize = 40;
/// Changed lines past which a file is only named.
const MAX_FILE_LINES: u64 = 1_500;
const MAX_FILE_CHARS: usize = 6_000;
const MAX_DIFF_CHARS: usize = 40_000;
const MAX_LINE_CHARS: usize = 240;
/// Read of a line before it is masked: a secret is recognised whole, and only
/// then cut to [`MAX_LINE_CHARS`].
const MAX_MASKED_LINE_CHARS: usize = 4 * MAX_LINE_CHARS;
/// Past this, Git is stopped rather than its output held in memory.
const MAX_DIFF_BYTES: usize = 4 * 1024 * 1024;

pub struct ChangeDigest {
    pub branch: String,
    pub target_branch: String,
    pub commits: Vec<BranchCommit>,
    /// Commits past the ones quoted.
    pub more_commits: usize,
    /// `path (+added -removed)`, with a word on content left out.
    pub files: Vec<String>,
    /// Files past the ones listed.
    pub more_files: usize,
    pub diff: String,
    pub template: Option<String>,
}

pub async fn change_digest(
    state: &GitState,
    feature_id: i64,
    target_branch: &str,
) -> Result<ChangeDigest, AppError> {
    let head = head_branch(state, feature_id).await?;
    let root = head.root.as_path();
    let host = origin(root).await?.host;
    let target = target_name(root, &head.name, target_branch).await?;
    let base = base_revision(root, &target)
        .await?
        .ok_or_else(|| crate::commands::missing_target_branch(&target))?;
    let (commits, changed, template) = tokio::try_join!(
        commits(root, &base, &head.sha),
        changed_files(root, &base, &head.sha),
        template::find(root, &base, host),
    )?;
    let ignored = ignored_files(root, &changed).await;
    let mut files = Vec::new();
    let mut readable = Vec::new();
    for file in changed.iter().take(MAX_FILES) {
        let omitted = file.omission(&ignored);
        if omitted.is_none() && readable.len() < MAX_DIFFED_FILES {
            readable.push(file.path.as_str());
        }
        files.push(file.describe(omitted));
    }
    let diff = diff(root, &base, &head.sha, &readable).await?;
    let more_commits = (commits.oldest.len() + commits.more).saturating_sub(MAX_COMMITS);
    let (commits, diff) = tokio::task::spawn_blocking(move || {
        let quoted = commits.oldest.into_iter().take(MAX_COMMITS);
        (quoted.map(shown_commit).collect(), shown_diff(&diff))
    })
    .await
    .map_err(|error| AppError::internal(format!("masking the changes stopped: {error}")))?;
    Ok(ChangeDigest {
        branch: head.name,
        target_branch: target,
        commits,
        more_commits,
        more_files: changed.len().saturating_sub(MAX_FILES),
        files,
        diff,
        template: template.map(|template| template.text),
    })
}

fn shown_commit(commit: BranchCommit) -> BranchCommit {
    let body: String = commit.body.chars().take(MAX_COMMIT_BODY_CHARS).collect();
    BranchCommit {
        subject: redact(&commit.subject),
        body: redact(&body),
    }
}

struct ChangedFile {
    path: String,
    /// `None` for a binary file.
    lines: Option<(u64, u64)>,
}

impl ChangedFile {
    fn omission(&self, ignored: &[String]) -> Option<&'static str> {
        let Some((added, removed)) = self.lines else {
            return Some("binary");
        };
        if is_sensitive(&self.path) || ignored.contains(&self.path) {
            Some("content withheld")
        } else if is_generated(&self.path) {
            Some("generated")
        } else if added + removed > MAX_FILE_LINES {
            Some("too large to show")
        } else {
            None
        }
    }

    fn describe(&self, omitted: Option<&str>) -> String {
        let path = &self.path;
        let counts = self
            .lines
            .map(|(added, removed)| format!("+{added} -{removed}"));
        match [counts.as_deref(), omitted]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(", ")
        {
            details if details.is_empty() => path.clone(),
            details => format!("{path} ({details})"),
        }
    }
}

/// What the branch changed since it left `base`, as the forge will show it.
async fn changed_files(root: &Path, base: &str, head: &str) -> Result<Vec<ChangedFile>, AppError> {
    let range = format!("{base}...{head}");
    let args = ["diff", "--numstat", "-z", "--no-renames", &range, "--"];
    let stats = run_git_background(&args, root).await?;
    Ok(stats
        .split('\0')
        .filter_map(|entry| {
            let mut fields = entry.splitn(3, '\t');
            let (added, removed) = (fields.next()?, fields.next()?);
            Some(ChangedFile {
                path: fields.next()?.to_string(),
                lines: added.trim().parse().ok().zip(removed.parse().ok()),
            })
        })
        .collect())
}

/// Tracked files a `.gitignore` names: committed by mistake more often than
/// on purpose, and often for what they hold. All of them when Git cannot tell,
/// as it refuses to for a path whose folder became a symbolic link.
async fn ignored_files(root: &Path, files: &[ChangedFile]) -> Vec<String> {
    if files.is_empty() {
        return Vec::new();
    }
    let args = ["check-ignore", "--no-index", "-z", "--stdin"];
    let listed: String = files
        .iter()
        .take(MAX_FILES)
        .map(|file| format!("{}\0", file.path))
        .collect();
    match run_git_probe_background_with_stdin(&args, root, listed.as_bytes()).await {
        Ok(ignored) => git_z::paths(&ignored.unwrap_or_default()),
        Err(error) => {
            warn!(%error, "ignored files unknown: no content is shown");
            git_z::paths(&listed)
        }
    }
}

async fn diff(root: &Path, base: &str, head: &str, files: &[&str]) -> Result<String, AppError> {
    if files.is_empty() {
        return Ok(String::new());
    }
    let range = format!("{base}...{head}");
    let literal: Vec<String> = files
        .iter()
        .map(|path| format!(":(literal){path}"))
        .collect();
    let mut args = vec![
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--no-renames",
        "--unified=2",
        &range,
        "--",
    ];
    args.extend(literal.iter().map(String::as_str));
    match run_git_background_bounded(&args, root, MAX_DIFF_BYTES).await? {
        BoundedGitOutput::Bytes(bytes) => Ok(bytes_to_string_lossy(bytes)),
        // Few lines, but endless ones: the names and the commits remain.
        BoundedGitOutput::ExceededLimit => Ok(String::new()),
    }
}

/// `diff` with what looks secret masked, and long lines, long files and the
/// whole cut to their limits, each cut said where it happens.
fn shown_diff(diff: &str) -> String {
    let mut clipped = String::new();
    for file in per_file(diff) {
        if clipped.len() >= MAX_DIFF_CHARS {
            clipped.push_str("[remaining files not shown]\n");
            break;
        }
        let room = MAX_FILE_CHARS.min(MAX_DIFF_CHARS - clipped.len());
        let (shown, whole) = first_lines(file, room);
        // `diff --git a/path b/path`, quoted when the path is unusual.
        let path = file.lines().next().unwrap_or_default();
        let masked = if is_settings(path.trim_end_matches('"')) {
            redact_settings(&shown)
        } else {
            redact(&shown)
        };
        for line in masked.lines() {
            push_line(&mut clipped, line, MAX_LINE_CHARS);
        }
        if !whole {
            clipped.push_str("[rest of this file not shown]\n");
        }
    }
    clipped
}

/// The lines of `file` that fill `room` once cut, and whether they are all.
fn first_lines(file: &str, room: usize) -> (String, bool) {
    let mut lines = String::new();
    let mut taken = 0;
    for line in file.lines() {
        if taken >= room {
            return (lines, false);
        }
        taken += line.len().min(MAX_LINE_CHARS) + 1;
        push_line(&mut lines, line, MAX_MASKED_LINE_CHARS);
    }
    (lines, true)
}

fn push_line(text: &mut String, line: &str, max_chars: usize) {
    match line.char_indices().nth(max_chars) {
        Some((end, _)) => {
            text.push_str(&line[..end]);
            text.push('…');
        }
        None => text.push_str(line),
    }
    text.push('\n');
}

fn per_file(diff: &str) -> Vec<&str> {
    let mut starts: Vec<usize> = diff
        .match_indices("diff --git ")
        .map(|(index, _)| index)
        .filter(|index| *index == 0 || diff.as_bytes()[index - 1] == b'\n')
        .collect();
    starts.push(diff.len());
    starts
        .windows(2)
        .map(|range| &diff[range[0]..range[1]])
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::creation::test_support::Repo;

    #[test]
    fn a_long_diff_is_cut_and_says_so() {
        let file = |name: &str, lines: usize| {
            let body = "+some changed line of ordinary length\n".repeat(lines);
            format!("diff --git a/{name} b/{name}\n{body}")
        };
        let long: String = (0..12)
            .map(|index| file(&format!("f{index}"), 400))
            .collect();
        let clipped = shown_diff(&long);
        assert!(clipped.len() < MAX_DIFF_CHARS + 2_000, "{}", clipped.len());
        assert!(clipped.contains("[rest of this file not shown]"));
        assert!(clipped.contains("[remaining files not shown]"));

        let wide = shown_diff(&format!("diff --git a/x b/x\n+{}\n", "é".repeat(5_000)));
        assert!(wide.chars().count() < 300);
    }

    #[test]
    fn a_secret_is_masked_in_the_way_its_file_is_written() {
        let key = "-----BEGIN PRIVATE KEY-----\n+MIIE\n";
        let shown = shown_diff(&format!(
            "diff --git a/deploy.yml b/deploy.yml\n+  password: letmein\n\
             diff --git a/form.ts b/form.ts\n+  password: string;\n+{key}\
             diff --git a/after.ts b/after.ts\n+const url = \"{}token=abcdef\";\n",
            "x".repeat(MAX_LINE_CHARS - 20)
        ));
        assert!(shown.contains("+  password: ***\n"), "{shown}");
        assert!(shown.contains("+  password: string;\n"), "{shown}");
        // A key cut before its end hides its own file, not the next one.
        assert!(shown.contains("[private key]") && shown.contains("+const url"));
        assert!(!shown.contains("abcdef"), "{shown}");
    }

    #[tokio::test]
    async fn only_committed_changes_of_the_branch_are_read() {
        let repo = Repo::new().await;
        repo.write("app.rs", "fn main() {}\n");
        repo.write(
            "src/key.txt",
            "api_key = \"sk-abcdefghijklmnopqrstuvwxyz\"\n",
        );
        repo.write(".env", "DATABASE_PASSWORD=hunter2\n");
        repo.write("local/notes.txt", "private notes\n");
        repo.write("local/\"quoted\".txt", "quoted notes\n");
        repo.write(".gitignore", "local/\n");
        repo.git(&["add", "-f", "."]);
        repo.git(&["commit", "-m", "feat: work"]);
        repo.write("draft.txt", "not committed\n");

        let digest = change_digest(&repo.state, 1, "main").await.unwrap();

        assert_eq!(digest.commits.len(), 1);
        assert!(digest.diff.contains("+fn main() {}"));
        for secret in [
            "hunter2",
            "sk-abcdef",
            "private notes",
            "quoted notes",
            "not committed",
        ] {
            assert!(!digest.diff.contains(secret), "{secret}: {}", digest.diff);
        }
        assert!(digest
            .files
            .contains(&".env (+1 -0, content withheld)".to_string()));
        assert!(digest
            .files
            .contains(&"local/notes.txt (+1 -0, content withheld)".to_string()));
        assert!(!digest.files.iter().any(|file| file.contains("draft.txt")));
    }

    #[tokio::test]
    async fn content_is_withheld_when_git_cannot_say_what_is_ignored() {
        let repo = Repo::new().await;
        repo.git(&["checkout", "-q", "main"]);
        repo.commit("folder/a.txt", "a\n", "feat: folder");
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["checkout", "-q", "-B", "feature/work"]);
        repo.git(&["rm", "-rq", "folder"]);
        std::os::unix::fs::symlink("elsewhere", repo.work().join("folder")).unwrap();
        repo.commit("app.rs", "fn main() {}\n", "feat: app");
        repo.git(&["add", "folder"]);
        repo.git(&["commit", "-q", "-m", "refactor: link the folder"]);

        let digest = change_digest(&repo.state, 1, "main").await.unwrap();

        assert_eq!(digest.diff, "");
        assert!(digest
            .files
            .contains(&"app.rs (+1 -0, content withheld)".to_string()));
    }

    #[tokio::test]
    async fn what_the_target_gained_meanwhile_is_not_the_branch_s_work() {
        let repo = Repo::new().await;
        repo.commit("app.rs", "fn main() {}\n", "feat: work");
        repo.git(&["checkout", "-q", "main"]);
        repo.commit("other.rs", "fn other() {}\n", "feat: elsewhere");
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["checkout", "-q", "feature/work"]);

        let digest = change_digest(&repo.state, 1, "origin/main").await.unwrap();

        assert_eq!(digest.files, ["app.rs (+1 -0)"]);
        assert!(!digest.diff.contains("other"));
    }
}
