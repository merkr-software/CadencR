//! A title and a description from the branch's commit messages: what the form
//! shows at once, and keeps when no model answers.

/// One commit of the branch, oldest first in every list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BranchCommit {
    pub subject: String,
    pub body: String,
}

/// A branch's commits, the ones past what is read only counted.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BranchCommits {
    pub oldest: Vec<BranchCommit>,
    pub more: usize,
}

/// Commits a description lists before summing up the rest.
const LISTED_COMMITS: usize = 30;
/// GitHub, the strictest of the three, refuses a longer title.
pub const MAX_TITLE_CHARS: usize = 255;

pub struct SuggestedText {
    pub title: String,
    pub body: String,
}

pub fn suggest(commits: &BranchCommits, branch: &str, template: Option<&str>) -> SuggestedText {
    let more = commits.more;
    let commits: Vec<&BranchCommit> = commits
        .oldest
        .iter()
        .filter(|commit| !is_fixup(&commit.subject))
        .collect();
    let (title, summary) = match commits.as_slice() {
        [] => (title_from_branch(branch), String::new()),
        [only] => (only.subject.clone(), without_trailers(&only.body)),
        [first, ..] => (first.subject.clone(), listed(&commits, more)),
    };
    let body = [summary.trim(), template.unwrap_or_default().trim()]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    SuggestedText {
        title: clip_title(&title),
        body,
    }
}

/// `title` on one line, within what every forge accepts.
pub fn clip_title(title: &str) -> String {
    let line = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= MAX_TITLE_CHARS {
        return line;
    }
    let kept: String = line.chars().take(MAX_TITLE_CHARS - 1).collect();
    format!("{}…", kept.trim_end())
}

/// Commits meant to disappear in a rebase say nothing to a reader.
fn is_fixup(subject: &str) -> bool {
    ["fixup! ", "squash! ", "amend! "]
        .iter()
        .any(|prefix| subject.starts_with(prefix))
}

fn listed(commits: &[&BranchCommit], more: usize) -> String {
    let mut lines: Vec<String> = commits
        .iter()
        .take(LISTED_COMMITS)
        .map(|commit| format!("- {}", commit.subject))
        .collect();
    let rest = commits.len().saturating_sub(LISTED_COMMITS) + more;
    if rest > 0 {
        lines.push(format!("- … (+{rest})"));
    }
    lines.join("\n")
}

/// `feature/export-the-report` reads `Export the report`.
fn title_from_branch(branch: &str) -> String {
    let name = branch.rsplit('/').next().unwrap_or(branch);
    let words = name.replace(['-', '_'], " ");
    let words = words.trim();
    let mut letters = words.chars();
    match letters.next() {
        Some(first) => first.to_uppercase().chain(letters).collect(),
        None => String::new(),
    }
}

/// A commit body without the closing lines written for tools.
fn without_trailers(body: &str) -> String {
    let mut lines: Vec<&str> = body.trim().lines().collect();
    while lines
        .last()
        .is_some_and(|line| line.trim().is_empty() || is_trailer(line))
    {
        lines.pop();
    }
    lines.join("\n")
}

fn is_trailer(line: &str) -> bool {
    const TRAILERS: [&str; 4] = [
        "co-authored-by",
        "signed-off-by",
        "change-id",
        "reviewed-by",
    ];
    line.split_once(':').is_some_and(|(key, _)| {
        TRAILERS
            .iter()
            .any(|trailer| key.trim().eq_ignore_ascii_case(trailer))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn branch(oldest: impl Into<Vec<BranchCommit>>) -> BranchCommits {
        BranchCommits {
            oldest: oldest.into(),
            more: 0,
        }
    }

    fn commit(subject: &str, body: &str) -> BranchCommit {
        BranchCommit {
            subject: subject.into(),
            body: body.into(),
        }
    }

    #[test]
    fn a_single_commit_is_the_proposal() {
        let commits = [commit(
            "feat: export the report",
            "As CSV and PDF.\n\nCloses #4\n\nCo-Authored-By: Bot <bot@example.com>",
        )];
        let text = suggest(&branch(commits), "feature/export", None);
        assert_eq!(text.title, "feat: export the report");
        assert_eq!(text.body, "As CSV and PDF.\n\nCloses #4");
    }

    #[test]
    fn several_commits_are_listed_above_the_template() {
        let commits = [
            commit("feat: export", "ignored"),
            commit("fixup! feat: export", ""),
            commit("test: cover the export", ""),
        ];
        let text = suggest(
            &branch(commits),
            "feature/export",
            Some("## Tests\n- [ ] Done\n"),
        );
        assert_eq!(text.title, "feat: export");
        assert_eq!(
            text.body,
            "- feat: export\n- test: cover the export\n\n## Tests\n- [ ] Done"
        );
    }

    #[test]
    fn a_long_branch_sums_up_what_it_does_not_list() {
        let commits: Vec<_> = (0..35)
            .map(|index| commit(&format!("step {index}"), ""))
            .collect();
        let commits = BranchCommits {
            more: 100,
            ..branch(commits)
        };
        let body = suggest(&commits, "work", None).body;
        assert_eq!(body.lines().count(), 31);
        assert!(body.ends_with("- … (+105)"));
    }

    #[test]
    fn a_branch_without_a_usable_commit_is_named_after_itself() {
        let text = suggest(&branch([]), "feature/export-the_report", None);
        assert_eq!(text.title, "Export the report");
        assert_eq!(text.body, "");
    }

    #[test]
    fn a_title_holds_on_one_line_within_the_limit() {
        assert_eq!(clip_title(" one\n two "), "one two");
        let clipped = clip_title(&"é".repeat(400));
        assert_eq!(clipped.chars().count(), MAX_TITLE_CHARS);
        assert!(clipped.ends_with('…'));
    }
}
