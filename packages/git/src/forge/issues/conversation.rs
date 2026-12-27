//! What people say under an issue, and the two writes a page may make to it: a
//! comment, and closing or reopening it.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use utoipa::ToSchema;

use super::{IssueState, IssueUser, IssuesError};
use crate::forge::github_query::{
    ask, change, graphql_number, refusal, repository_variables, Nodes, PageInfo,
};
use crate::forge::provider::ForgeContext;

/// GitHub's own limit for a comment.
const MAX_COMMENT_CHARS: usize = 65_536;

pub(in crate::forge) const COMMENT_FIELDS: &str = "
fragment CommentFields on Comment {
  id
  body
  createdAt
  author { login avatarUrl }
  ... on IssueComment { url }
  ... on PullRequestReviewComment { url }
}";

const COMMENTS_QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      comments(last: 100) { pageInfo { hasNextPage: hasPreviousPage endCursor: startCursor } nodes { ...CommentFields } }
    }
  }
}";

const ID_QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { issue(number: $number) { id } }
}";

/// Text another person wrote, except the connected account's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginComment)]
pub struct Comment {
    pub id: String,
    pub author: Option<IssueUser>,
    /// In the forge's Markdown.
    pub body_markdown: String,
    pub created_at: String,
    pub url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginComments)]
pub struct Comments {
    /// Oldest first.
    pub comments: Vec<Comment>,
    /// Only the 100 most recent are here: older ones exist.
    pub truncated: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::forge) struct CommentNode {
    id: String,
    body: String,
    created_at: String,
    author: Option<IssueUser>,
    url: Option<String>,
}

impl From<CommentNode> for Comment {
    fn from(node: CommentNode) -> Self {
        Self {
            id: node.id,
            author: node.author,
            body_markdown: node.body,
            created_at: node.created_at,
            url: node.url,
        }
    }
}

#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
struct Repository {
    issue: Option<Issue>,
}

#[derive(Deserialize)]
struct Issue {
    #[serde(default)]
    id: String,
    comments: Option<Connection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    page_info: PageInfo,
    #[serde(flatten)]
    nodes: Nodes<CommentNode>,
}

pub async fn comments(ctx: &ForgeContext, number: u64) -> Result<Comments, IssuesError> {
    let query = format!("{COMMENTS_QUERY}{COMMENT_FIELDS}");
    let found = issue(ctx, &query, number).await?;
    let found = found.comments.ok_or(IssuesError::NotFound)?;
    Ok(Comments {
        truncated: found.page_info.has_next_page,
        comments: found.nodes.seen().map(Comment::from).collect(),
    })
}

/// Posts `body` under issue `number`, as the connected account.
pub async fn comment(ctx: &ForgeContext, number: u64, body: &str) -> Result<Comment, IssuesError> {
    let body = comment_text(body)?;
    let subject = issue(ctx, ID_QUERY, number).await?.id;
    add_comment(ctx, &subject, body).await
}

pub async fn set_state(
    ctx: &ForgeContext,
    number: u64,
    state: IssueState,
) -> Result<(), IssuesError> {
    let id = issue(ctx, ID_QUERY, number).await?.id;
    let (field, input_type) = match state {
        IssueState::Closed => (
            "closeIssue(input: $input) { clientMutationId issue { id } }",
            "CloseIssueInput",
        ),
        IssueState::Open => (
            "reopenIssue(input: $input) { clientMutationId issue { id } }",
            "ReopenIssueInput",
        ),
    };
    change(ctx, field, input_type, json!({ "issueId": id }))
        .await
        .map(|_| ())
}

/// `subject` is an issue or a pull request the caller just resolved in the
/// project's repository.
pub(in crate::forge) async fn add_comment(
    ctx: &ForgeContext,
    subject: &str,
    body: &str,
) -> Result<Comment, IssuesError> {
    let done = change(
        ctx,
        "addComment(input: $input) { commentEdge { node { id body createdAt url author { login avatarUrl } } } }",
        "AddCommentInput",
        json!({ "subjectId": subject, "body": body }),
    )
    .await?;
    written(done["commentEdge"]["node"].clone())
}

pub(in crate::forge) fn written(node: Value) -> Result<Comment, IssuesError> {
    serde_json::from_value::<CommentNode>(node)
        .map(Comment::from)
        .map_err(|error| IssuesError::Unavailable(format!("invalid GitHub response: {error}")))
}

/// A comment GitHub would take, whitespace around it aside.
pub(in crate::forge) fn comment_text(body: &str) -> Result<&str, IssuesError> {
    let body = body.trim();
    if body.is_empty() {
        return Err(IssuesError::Invalid("the comment is empty".into()));
    }
    if body.chars().count() > MAX_COMMENT_CHARS {
        return Err(IssuesError::Invalid(format!(
            "a comment takes {MAX_COMMENT_CHARS} characters at most"
        )));
    }
    Ok(body)
}

async fn issue(ctx: &ForgeContext, query: &str, number: u64) -> Result<Issue, IssuesError> {
    let mut variables = repository_variables(ctx);
    variables["number"] = json!(graphql_number(number)?);
    let answer = ask::<Data>(ctx, query, &variables).await?;
    answer
        .data
        .and_then(|data| data.repository?.issue)
        .ok_or_else(|| refusal(answer.errors))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::github_query::test_support::github;

    fn comment_node(body: &str) -> Value {
        json!({
            "id": "C_1", "body": body, "createdAt": "2026-12-01T00:00:00Z",
            "url": "https://github.com/acme/repo/issues/7#issuecomment-1",
            "author": {"login": "ada", "avatarUrl": "https://a.test/1"}
        })
    }

    #[tokio::test]
    async fn reads_the_latest_comments_and_says_when_older_ones_exist() {
        let fake = github(vec![(
            "comments(last",
            json!({"data": {"repository": {"issue": {"comments": {
                "pageInfo": {"hasNextPage": true, "endCursor": "x"},
                "nodes": [comment_node("Same here"), null]
            }}}}}),
        )])
        .await;
        let read = comments(&fake.ctx, 7).await.unwrap();
        assert!(read.truncated);
        assert_eq!(read.comments.len(), 1);
        assert_eq!(read.comments[0].body_markdown, "Same here");
        assert_eq!(fake.sent("comments(last")[0]["variables"]["number"], 7);
    }

    #[tokio::test]
    async fn a_comment_goes_to_the_issue_of_the_projects_repository() {
        let fake = github(vec![
            (
                "addComment",
                json!({"data": {"done": {"commentEdge": {"node": comment_node("Fixed")}}}}),
            ),
            (
                "{ id }",
                json!({"data": {"repository": {"issue": {"id": "I_7"}}}}),
            ),
        ])
        .await;
        let posted = comment(&fake.ctx, 7, "  Fixed\n").await.unwrap();
        assert_eq!(posted.body_markdown, "Fixed");
        let sent = fake.sent("addComment");
        assert_eq!(
            sent[0]["variables"]["input"],
            json!({"subjectId": "I_7", "body": "Fixed"})
        );
        for refused in ["", "  \n", &"x".repeat(MAX_COMMENT_CHARS + 1)] {
            let error = comment(&fake.ctx, 7, refused).await.unwrap_err();
            assert!(matches!(error, IssuesError::Invalid(_)));
        }
        assert_eq!(fake.sent("addComment").len(), 1);
    }

    /// The number of a pull request resolves to no issue: `issues:write` never
    /// writes to one.
    #[tokio::test]
    async fn a_pull_request_is_not_an_issue_to_write_to() {
        let fake = github(vec![(
            "{ id }",
            json!({"data": {"repository": {"issue": null}},
                   "errors": [{"type": "NOT_FOUND", "message": "no"}]}),
        )])
        .await;
        let error = comment(&fake.ctx, 9, "Hello").await.unwrap_err();
        assert!(matches!(error, IssuesError::NotFound));
        let error = set_state(&fake.ctx, 9, IssueState::Closed)
            .await
            .unwrap_err();
        assert!(matches!(error, IssuesError::NotFound));
    }

    #[tokio::test]
    async fn closes_and_reopens_and_repeats_what_github_refuses() {
        let fake = github(vec![
            (
                "closeIssue",
                json!({"data": {"done": {"clientMutationId": null, "issue": {"id": "I_7"}}}}),
            ),
            (
                "reopenIssue",
                json!({"data": {"done": null}, "errors": [{"type": "UNPROCESSABLE", "message": "Issue is locked"}]}),
            ),
            (
                "{ id }",
                json!({"data": {"repository": {"issue": {"id": "I_7"}}}}),
            ),
        ])
        .await;
        set_state(&fake.ctx, 7, IssueState::Closed).await.unwrap();
        assert_eq!(
            fake.sent("closeIssue")[0]["variables"]["input"],
            json!({"issueId": "I_7"})
        );
        let refused = set_state(&fake.ctx, 7, IssueState::Open).await.unwrap_err();
        assert!(matches!(refused, IssuesError::Refused(why) if why == "Issue is locked"));
    }
}
