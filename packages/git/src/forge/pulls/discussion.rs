//! What was said on a pull request: its comments, its reviews, and the threads
//! on its lines.

use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;

use crate::forge::github_query::{
    ask, graphql_number, refusal, repository_variables, Nodes, PageInfo,
};
use crate::forge::issues::{Comment, CommentNode, IssueUser, IssuesError, COMMENT_FIELDS};
use crate::forge::provider::{ForgeContext, ThreadSide};

/// The comments and reviews are the latest, the threads the first: GitHub
/// orders these by where they are in the diff.
const QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      comments(last: 100) { pageInfo { hasNextPage: hasPreviousPage endCursor: startCursor } nodes { ...CommentFields } }
      reviews(last: 100) {
        pageInfo { hasNextPage: hasPreviousPage endCursor: startCursor }
        nodes { id state body submittedAt url author { login avatarUrl } }
      }
      reviewThreads(first: 100) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line startLine diffSide viewerCanResolve viewerCanUnresolve viewerCanReply
          first: comments(first: 1) { nodes { diffHunk } }
          comments(last: 50) { nodes { ...CommentFields } }
        }
      }
    }
  }
}";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = PluginPullReviewState)]
pub enum PullReviewState {
    Approved,
    ChangesRequested,
    Commented,
    Dismissed,
}

impl PullReviewState {
    /// `None` for a review still being written.
    pub(super) fn parse(state: &str) -> Option<Self> {
        Some(match state {
            "APPROVED" => Self::Approved,
            "CHANGES_REQUESTED" => Self::ChangesRequested,
            "COMMENTED" => Self::Commented,
            "DISMISSED" => Self::Dismissed,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullDiscussion)]
pub struct PullDiscussion {
    /// Oldest first, as the reviews.
    pub comments: Vec<Comment>,
    /// Submitted ones only.
    pub reviews: Vec<PullReview>,
    pub threads: Vec<PullThread>,
    /// More exists than the 100 of a kind given here.
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullReview)]
pub struct PullReview {
    pub id: String,
    pub author: Option<IssueUser>,
    pub state: PullReviewState,
    /// Empty for a review made of line comments only.
    pub body_markdown: String,
    pub submitted_at: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullThread)]
pub struct PullThread {
    pub id: String,
    pub path: String,
    /// The last line it is about; `None` once the diff no longer has it.
    pub line: Option<u32>,
    pub start_line: Option<u32>,
    pub side: ThreadSide,
    pub resolved: bool,
    pub outdated: bool,
    /// Whether the connected account may resolve it, or reopen it.
    pub can_resolve: bool,
    pub can_reply: bool,
    /// The lines it was written under, as a unified hunk.
    pub diff_hunk: String,
    pub comments: Vec<Comment>,
}

#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    pull_request: Option<Said>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Said {
    comments: Connection<CommentNode>,
    reviews: Connection<ReviewNode>,
    review_threads: Connection<ThreadNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection<T> {
    page_info: PageInfo,
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewNode {
    id: String,
    state: String,
    body: String,
    submitted_at: Option<String>,
    url: Option<String>,
    author: Option<IssueUser>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ThreadNode {
    id: String,
    is_resolved: bool,
    is_outdated: bool,
    path: String,
    line: Option<u32>,
    start_line: Option<u32>,
    diff_side: String,
    viewer_can_resolve: bool,
    viewer_can_unresolve: bool,
    viewer_can_reply: bool,
    first: Nodes<Hunk>,
    comments: Nodes<CommentNode>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Hunk {
    diff_hunk: String,
}

pub(super) async fn discussion(
    ctx: &ForgeContext,
    number: u64,
) -> Result<PullDiscussion, IssuesError> {
    let mut variables = repository_variables(ctx);
    variables["number"] = json!(graphql_number(number)?);
    let answer = ask::<Data>(ctx, &format!("{QUERY}{COMMENT_FIELDS}"), &variables).await?;
    let Some(said) = answer.data.and_then(|data| data.repository?.pull_request) else {
        return Err(refusal(answer.errors));
    };
    Ok(PullDiscussion {
        truncated: said.comments.page_info.has_next_page
            || said.reviews.page_info.has_next_page
            || said.review_threads.page_info.has_next_page,
        comments: said
            .comments
            .nodes
            .into_iter()
            .flatten()
            .map(Comment::from)
            .collect(),
        reviews: said
            .reviews
            .nodes
            .into_iter()
            .flatten()
            .filter_map(review)
            .collect(),
        threads: said
            .review_threads
            .nodes
            .into_iter()
            .flatten()
            .map(thread)
            .collect(),
    })
}

fn review(node: ReviewNode) -> Option<PullReview> {
    Some(PullReview {
        state: PullReviewState::parse(&node.state)?,
        id: node.id,
        author: node.author,
        body_markdown: node.body,
        submitted_at: node.submitted_at?,
        url: node.url,
    })
}

fn thread(node: ThreadNode) -> PullThread {
    PullThread {
        can_resolve: if node.is_resolved {
            node.viewer_can_unresolve
        } else {
            node.viewer_can_resolve
        },
        id: node.id,
        path: node.path,
        line: node.line,
        start_line: node.start_line,
        side: if node.diff_side == "LEFT" {
            ThreadSide::Old
        } else {
            ThreadSide::New
        },
        resolved: node.is_resolved,
        outdated: node.is_outdated,
        can_reply: node.viewer_can_reply,
        diff_hunk: node
            .first
            .seen()
            .next()
            .map_or_else(String::new, |first| first.diff_hunk),
        comments: node.comments.seen().map(Comment::from).collect(),
    }
}

#[cfg(test)]
pub(super) mod test_support {
    use serde_json::{json, Value};

    /// A discussion with one comment, saying `body`, one approval, one review
    /// being written, and one thread on the old side.
    pub fn discussion_answer(body: &str) -> Value {
        let comment = json!({
            "id": "C_1", "body": body, "createdAt": "2026-12-01T00:00:00Z", "url": null,
            "author": {"login": "ada", "avatarUrl": null}
        });
        let last = json!({"hasNextPage": false, "endCursor": null});
        json!({"data": {"repository": {"pullRequest": {
            "comments": {"pageInfo": last, "nodes": [comment]},
            "reviews": {"pageInfo": {"hasNextPage": true, "endCursor": "x"}, "nodes": [
                {"id": "R_1", "state": "APPROVED", "body": "", "submittedAt": "2026-12-02T00:00:00Z", "url": null, "author": null},
                {"id": "R_2", "state": "PENDING", "body": "wip", "submittedAt": null, "url": null, "author": null}
            ]},
            "reviewThreads": {"pageInfo": last, "nodes": [{
                "id": "T_1", "isResolved": true, "isOutdated": false, "path": "src/a.rs", "line": 12, "startLine": 10,
                "diffSide": "LEFT", "viewerCanResolve": false, "viewerCanUnresolve": true, "viewerCanReply": true,
                "first": {"nodes": [{"diffHunk": "@@ -1 +1 @@\n-a\n+b"}]}, "comments": {"nodes": [comment]}
            }]}
        }}}})
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::discussion_answer;
    use super::*;
    use crate::forge::github_query::test_support::github;

    #[tokio::test]
    async fn reads_comments_submitted_reviews_and_threads() {
        let fake = github(vec![("reviewThreads", discussion_answer("Why?"))]).await;
        let read = discussion(&fake.ctx, 7).await.unwrap();
        assert!(read.truncated);
        assert_eq!(read.comments[0].body_markdown, "Why?");
        assert_eq!(read.reviews.len(), 1);
        assert_eq!(read.reviews[0].state, PullReviewState::Approved);
        let thread = &read.threads[0];
        assert_eq!((thread.start_line, thread.line), (Some(10), Some(12)));
        assert_eq!(thread.side, ThreadSide::Old);
        assert!(thread.resolved && thread.can_resolve);
        assert!(thread.diff_hunk.starts_with("@@"));
    }
}
