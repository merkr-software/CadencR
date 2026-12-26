use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::domain::git::forge::ThreadSide;

pub(crate) const MAX_FINDINGS: usize = 100;
pub(crate) const MAX_REPORT_CHARS: usize = 4_000;
const MAX_TITLE_CHARS: usize = 200;
const MAX_BODY_CHARS: usize = 8_000;
const MAX_PATH_CHARS: usize = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
#[schema(as = ForgeSubjectKind)]
pub enum SubjectKind {
    Issue,
    Pull,
}

/// What the conversation was started for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
#[schema(as = ForgeConversationPurpose)]
pub enum Purpose {
    /// Do what the issue asks.
    Work,
    /// Review the pull request.
    Review,
    /// Answer its review comments.
    Address,
    /// Fix its failing checks.
    Checks,
}

/// A conversation and what it is about.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, ToSchema)]
pub struct ForgeConversationLink {
    pub feature_id: i64,
    pub kind: SubjectKind,
    /// The web address of the project's repository.
    pub repository: String,
    pub number: i64,
    pub purpose: Purpose,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = ForgeConversationActivity)]
pub enum ConversationActivity {
    /// Prepared, nothing sent yet.
    Draft,
    Working,
    /// The agent waits for an answer or an approval.
    Waiting,
    Idle,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
pub struct ForgeConversation {
    pub feature_id: i64,
    pub project_id: i64,
    pub title: String,
    pub kind: SubjectKind,
    pub number: i64,
    pub purpose: Purpose,
    pub activity: ConversationActivity,
    /// What the agent last said of the pull request as a whole, in Markdown.
    pub report: Option<String>,
    /// Those the user has not decided on.
    pub open_findings: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
#[schema(as = PullFindingSeverity)]
pub enum FindingSeverity {
    MustFix,
    ShouldFix,
    Suggestion,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
#[schema(as = PullFindingStatus)]
pub enum FindingStatus {
    Open,
    /// Copied into the user's review.
    Taken,
    Dismissed,
}

/// Written by an agent; nobody but the user has read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PullFinding)]
pub struct Finding {
    pub id: i64,
    /// `None` once its conversation is deleted.
    pub feature_id: Option<i64>,
    /// The commit its lines count on.
    pub head_sha: String,
    pub path: String,
    pub line: i64,
    pub start_line: Option<i64>,
    pub side: ThreadSide,
    pub severity: FindingSeverity,
    pub title: String,
    /// In Markdown.
    pub body: String,
    pub status: FindingStatus,
    pub created_at: String,
}

/// One finding as the agent reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewFinding {
    pub path: String,
    pub line: i64,
    #[serde(default)]
    pub start_line: Option<i64>,
    #[serde(default)]
    pub side: Option<ThreadSide>,
    pub severity: FindingSeverity,
    pub title: String,
    #[serde(default)]
    pub body: String,
}

/// The commit a report is about, in full: lines are only found again from it.
pub(crate) fn check_head(sha: &str) -> Result<String, String> {
    let sha = sha.trim();
    if matches!(sha.len(), 40 | 64) && sha.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Ok(sha.to_ascii_lowercase());
    }
    Err("`head_sha` must be the full SHA of the head commit you read".into())
}

/// Each problem names the finding by its 1-based position, so the agent can
/// send the whole list again.
pub(crate) fn check_findings(findings: &[NewFinding]) -> Result<(), String> {
    if findings.len() > MAX_FINDINGS {
        return Err(format!(
            "send at most {MAX_FINDINGS} findings a call, the ones that matter"
        ));
    }
    for (index, finding) in findings.iter().enumerate() {
        let problem = if finding.path.trim().is_empty() || finding.path.len() > MAX_PATH_CHARS {
            Some("`path` must be a file of the repository".to_string())
        } else if finding.path.starts_with('/') {
            Some("`path` must be relative to the repository's root".to_string())
        } else if finding.line < 1 {
            Some("`line` starts at 1".to_string())
        } else if finding
            .start_line
            .is_some_and(|start| start < 1 || start > finding.line)
        {
            Some("`start_line` must be between 1 and `line`".to_string())
        } else if finding.title.trim().is_empty() || too_long(&finding.title, MAX_TITLE_CHARS) {
            Some(format!("`title` takes 1 to {MAX_TITLE_CHARS} characters"))
        } else if too_long(&finding.body, MAX_BODY_CHARS) {
            Some(format!("`body` takes at most {MAX_BODY_CHARS} characters"))
        } else {
            None
        };
        if let Some(problem) = problem {
            return Err(format!("finding {}: {problem}", index + 1));
        }
    }
    Ok(())
}

fn too_long(text: &str, limit: usize) -> bool {
    text.chars().count() > limit
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_malformed_finding_is_named_by_its_position() {
        let good = NewFinding {
            path: "src/a.rs".into(),
            line: 12,
            start_line: Some(10),
            side: None,
            severity: FindingSeverity::MustFix,
            title: "Loses the port".into(),
            body: String::new(),
        };
        assert_eq!(check_findings(std::slice::from_ref(&good)), Ok(()));
        for (wrong, needle) in [
            (
                NewFinding {
                    path: "/abs/a.rs".into(),
                    ..good.clone()
                },
                "relative",
            ),
            (
                NewFinding {
                    line: 0,
                    start_line: None,
                    ..good.clone()
                },
                "starts at 1",
            ),
            (
                NewFinding {
                    start_line: Some(20),
                    ..good.clone()
                },
                "between 1 and",
            ),
            (
                NewFinding {
                    title: " ".into(),
                    ..good.clone()
                },
                "`title`",
            ),
            (
                NewFinding {
                    body: "x".repeat(MAX_BODY_CHARS + 1),
                    ..good.clone()
                },
                "`body`",
            ),
        ] {
            let error = check_findings(&[good.clone(), wrong]).unwrap_err();
            assert!(
                error.starts_with("finding 2: ") && error.contains(needle),
                "{error}"
            );
        }
        assert!(check_findings(&vec![good; MAX_FINDINGS + 1]).is_err());
    }
}
