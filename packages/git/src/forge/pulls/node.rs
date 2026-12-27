//! A pull request as GitHub's GraphQL gives it to the list and the detail.

use serde::Deserialize;

use super::{Pull, PullReviewState, PullReviewer, PullViewer, PullViewerReview};
use crate::forge::github_query::{Named, Nodes};
use crate::forge::issues::{IssueLabel, IssueUser};
use crate::forge::merging::ReviewerDecision;
use crate::forge::provider::{CiState, PrState, ReviewState};

pub(super) const PULL_FIELDS: &str = "
fragment PullFields on PullRequest {
  number
  title
  state
  isDraft
  url
  createdAt
  updatedAt
  headRefName
  headRefOid
  baseRefName
  additions
  deletions
  changedFiles
  totalCommentsCount
  mergeable
  reviewDecision
  viewerDidAuthor
  viewerLatestReviewRequest { id }
  viewerLatestReview { state submittedAt commit { oid } }
  repository { nameWithOwner }
  author { login avatarUrl }
  labels(first: 20) { nodes { name color } }
  reviewRequests(first: 10) {
    nodes {
      requestedReviewer {
        ... on User { login avatarUrl }
        ... on Bot { login avatarUrl }
        ... on Mannequin { login avatarUrl }
        ... on Team { login: slug avatarUrl }
      }
    }
  }
  latestReviews(first: 10) { nodes { state author { login avatarUrl } } }
  tip: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
}";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PullNode {
    pub number: u64,
    title: String,
    state: String,
    is_draft: bool,
    url: String,
    created_at: String,
    updated_at: String,
    head_ref_name: String,
    pub head_ref_oid: String,
    base_ref_name: String,
    additions: u32,
    deletions: u32,
    changed_files: u32,
    #[serde(default)]
    total_comments_count: Option<u32>,
    mergeable: String,
    review_decision: Option<String>,
    viewer_did_author: bool,
    viewer_latest_review_request: Option<serde::de::IgnoredAny>,
    viewer_latest_review: Option<ViewerReview>,
    pub repository: Named,
    author: Option<IssueUser>,
    labels: Option<Nodes<IssueLabel>>,
    review_requests: Option<Nodes<ReviewRequest>>,
    latest_reviews: Option<Nodes<Review>>,
    tip: Nodes<CommitNode>,
    /// Asked for on the account's own pull requests only.
    review_threads: Option<Nodes<Thread>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ViewerReview {
    state: String,
    submitted_at: Option<String>,
    commit: Option<Oid>,
}

#[derive(Deserialize)]
struct Oid {
    oid: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewRequest {
    /// Empty for a kind of reviewer the query does not name.
    requested_reviewer: Option<MaybeUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaybeUser {
    login: Option<String>,
    avatar_url: Option<String>,
}

#[derive(Deserialize)]
struct Review {
    state: String,
    author: Option<IssueUser>,
}

#[derive(Deserialize)]
struct CommitNode {
    commit: Commit,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Commit {
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct Rollup {
    state: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    is_resolved: bool,
}

impl PullNode {
    pub fn into_pull(self) -> Pull {
        Pull {
            number: self.number,
            title: self.title,
            state: pull_state(&self.state, self.is_draft),
            url: self.url,
            created_at: self.created_at,
            updated_at: self.updated_at,
            head_branch: self.head_ref_name,
            base_branch: self.base_ref_name,
            head_sha: self.head_ref_oid,
            additions: self.additions,
            deletions: self.deletions,
            changed_files: self.changed_files,
            comments: self.total_comments_count.unwrap_or_default(),
            labels: self
                .labels
                .map_or_else(Vec::new, |labels| labels.seen().collect()),
            checks: self
                .tip
                .seen()
                .find_map(|node| node.commit.status_check_rollup)
                .map_or(CiState::None, |rollup| rollup_state(&rollup.state)),
            conflicts: self.mergeable == "CONFLICTING",
            decision: match self.review_decision.as_deref() {
                Some("APPROVED") => ReviewState::Approved,
                Some("CHANGES_REQUESTED") => ReviewState::ChangesRequested,
                Some("REVIEW_REQUIRED") => ReviewState::Pending,
                _ => ReviewState::None,
            },
            reviewers: reviewers(
                self.author.as_ref(),
                self.latest_reviews,
                self.review_requests,
            ),
            viewer: PullViewer {
                is_author: self.viewer_did_author,
                review_requested: self.viewer_latest_review_request.is_some(),
                review: self.viewer_latest_review.and_then(viewer_review),
            },
            unresolved_threads: self.review_threads.map(|threads| {
                let open = threads.seen().filter(|thread| !thread.is_resolved).count();
                u32::try_from(open).unwrap_or(u32::MAX)
            }),
            author: self.author,
        }
    }
}

/// A review being written is not one the pull request got.
fn viewer_review(review: ViewerReview) -> Option<PullViewerReview> {
    Some(PullViewerReview {
        state: PullReviewState::parse(&review.state)?,
        head_sha: review.commit.map(|commit| commit.oid),
        submitted_at: review.submitted_at,
    })
}

/// Who was asked and has not answered, after those who did: someone asked
/// again is waited for whatever they said before.
fn reviewers(
    author: Option<&IssueUser>,
    reviews: Option<Nodes<Review>>,
    requests: Option<Nodes<ReviewRequest>>,
) -> Vec<PullReviewer> {
    let asked: Vec<IssueUser> = requests
        .into_iter()
        .flat_map(Nodes::seen)
        .filter_map(|request| {
            let user = request.requested_reviewer?;
            Some(IssueUser {
                login: user.login?,
                avatar_url: user.avatar_url,
            })
        })
        .collect();
    let mut reviewers: Vec<PullReviewer> = reviews
        .into_iter()
        .flat_map(Nodes::seen)
        .filter_map(|review| {
            let decision = match review.state.as_str() {
                "APPROVED" => ReviewerDecision::Approved,
                "CHANGES_REQUESTED" => ReviewerDecision::ChangesRequested,
                "COMMENTED" | "DISMISSED" => ReviewerDecision::Commented,
                _ => return None,
            };
            Some(PullReviewer {
                user: review.author?,
                decision,
            })
        })
        .filter(|reviewer| {
            Some(&reviewer.user.login) != author.map(|author| &author.login)
                && asked.iter().all(|user| user.login != reviewer.user.login)
        })
        .collect();
    reviewers.extend(asked.into_iter().map(|user| PullReviewer {
        user,
        decision: ReviewerDecision::Pending,
    }));
    reviewers
}

fn pull_state(state: &str, draft: bool) -> PrState {
    match state {
        "MERGED" => PrState::Merged,
        "CLOSED" => PrState::Closed,
        _ if draft => PrState::Draft,
        _ => PrState::Open,
    }
}

fn rollup_state(state: &str) -> CiState {
    match state {
        "SUCCESS" => CiState::Passing,
        "FAILURE" | "ERROR" => CiState::Failing,
        _ => CiState::Running,
    }
}

#[cfg(test)]
pub(super) mod test_support {
    use serde_json::{json, Value};

    pub fn pull_node(number: u64, overrides: Value) -> Value {
        let mut node = json!({
            "number": number, "title": "Keep the port", "state": "OPEN", "isDraft": false,
            "url": format!("https://github.com/acme/repo/pull/{number}"),
            "createdAt": "2026-12-01T00:00:00Z", "updatedAt": "2026-12-02T00:00:00Z",
            "headRefName": "fix/port", "headRefOid": "a".repeat(40), "baseRefName": "main",
            "additions": 12, "deletions": 3, "changedFiles": 2, "totalCommentsCount": 4,
            "mergeable": "MERGEABLE", "reviewDecision": "REVIEW_REQUIRED",
            "viewerDidAuthor": false, "viewerLatestReviewRequest": null, "viewerLatestReview": null,
            "repository": {"nameWithOwner": "acme/repo"},
            "author": {"login": "ada", "avatarUrl": "https://a.test/1"},
            "labels": {"nodes": [{"name": "bug", "color": "d73a4a"}]},
            "reviewRequests": {"nodes": []}, "latestReviews": {"nodes": []},
            "tip": {"nodes": [{"commit": {"statusCheckRollup": {"state": "SUCCESS"}}}]}
        });
        for (key, value) in overrides.as_object().unwrap() {
            node[key] = value.clone();
        }
        node
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::test_support::pull_node;
    use super::*;

    fn pull(overrides: serde_json::Value) -> Pull {
        serde_json::from_value::<PullNode>(pull_node(7, overrides))
            .unwrap()
            .into_pull()
    }

    #[test]
    fn a_reviewer_asked_again_is_waited_for() {
        let read = pull(json!({
            "latestReviews": {"nodes": [
                {"state": "APPROVED", "author": {"login": "bob", "avatarUrl": null}},
                {"state": "CHANGES_REQUESTED", "author": {"login": "cleo", "avatarUrl": null}},
                {"state": "COMMENTED", "author": {"login": "ada", "avatarUrl": null}},
                {"state": "APPROVED", "author": null}
            ]},
            "reviewRequests": {"nodes": [
                {"requestedReviewer": {"login": "cleo", "avatarUrl": null}},
                {"requestedReviewer": {"login": "core-team", "avatarUrl": null}},
                {"requestedReviewer": null}, {"requestedReviewer": {}}
            ]}
        }));
        let positions: Vec<(&str, ReviewerDecision)> = read
            .reviewers
            .iter()
            .map(|reviewer| (reviewer.user.login.as_str(), reviewer.decision))
            .collect();
        assert_eq!(
            positions,
            [
                ("bob", ReviewerDecision::Approved),
                ("cleo", ReviewerDecision::Pending),
                ("core-team", ReviewerDecision::Pending)
            ]
        );
    }

    #[test]
    fn states_checks_and_the_viewers_part_are_read() {
        let read = pull(json!({
            "isDraft": true, "mergeable": "CONFLICTING", "reviewDecision": null,
            "viewerLatestReviewRequest": {"id": "RR_1"},
            "viewerLatestReview": {"state": "CHANGES_REQUESTED", "submittedAt": "2026-12-01T10:00:00Z", "commit": {"oid": "b"}},
            "tip": {"nodes": [{"commit": {"statusCheckRollup": {"state": "EXPECTED"}}}]},
            "reviewThreads": {"nodes": [{"isResolved": true}, {"isResolved": false}]}
        }));
        assert_eq!(read.state, PrState::Draft);
        assert_eq!(read.checks, CiState::Running);
        assert_eq!(read.decision, ReviewState::None);
        assert!(read.conflicts && read.viewer.review_requested);
        let review = read.viewer.review.unwrap();
        assert_eq!(review.state, PullReviewState::ChangesRequested);
        assert_eq!(review.head_sha.as_deref(), Some("b"));
        assert_eq!(read.unresolved_threads, Some(1));

        let read = pull(json!({
            "state": "MERGED",
            "viewerLatestReview": {"state": "PENDING", "submittedAt": null, "commit": null},
            "tip": {"nodes": [{"commit": {"statusCheckRollup": null}}]}
        }));
        assert_eq!(read.state, PrState::Merged);
        assert_eq!(read.checks, CiState::None);
        assert!(read.viewer.review.is_none());
        assert_eq!(read.unresolved_threads, None);
    }
}
