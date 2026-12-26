//! What a page writes to a pull request, as the connected account: a review,
//! a comment, an answer, a thread resolved, its state.
//!
//! A thread is named by an id of the whole of GitHub, so each write first
//! checks that it belongs to the pull request it claims.

use serde::Deserialize;
use serde_json::{json, Value};
use utoipa::ToSchema;

use super::files::commit;
use crate::forge::github::github_auth;
use crate::forge::github_query::{
    ask, change, full_name, graphql_number, refusal, repository_variables, Named,
};
use crate::forge::issues::{add_comment, comment_text, written, Comment, IssuesError};
use crate::forge::provider::{ForgeContext, ThreadSide};

const MAX_LINE_COMMENTS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = PluginReviewEvent)]
pub enum ReviewEvent {
    Comment,
    Approve,
    RequestChanges,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(as = PluginReviewSubmission)]
pub struct ReviewSubmission {
    pub event: ReviewEvent,
    /// Required unless it approves or carries line comments.
    #[serde(default)]
    pub body: String,
    /// The commit that was read: what the line numbers count on.
    pub head_sha: String,
    #[serde(default)]
    pub comments: Vec<LineComment>,
}

#[derive(Debug, Clone, Deserialize, ToSchema)]
#[schema(as = PluginLineComment)]
pub struct LineComment {
    pub path: String,
    /// The last line it is about, on `side`; it must be in the diff.
    pub line: u32,
    /// The first one, when it is about several.
    pub start_line: Option<u32>,
    pub side: ThreadSide,
    pub body: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = PluginPullChangeKind)]
pub enum PullChange {
    Close,
    Reopen,
    Ready,
    Draft,
}

pub(super) async fn submit_review(
    ctx: &ForgeContext,
    number: u64,
    review: &ReviewSubmission,
) -> Result<(), IssuesError> {
    let number = graphql_number(number)?;
    let request = github_auth(
        ctx,
        ctx.http.post(&format!(
            "{}/repos/{}/pulls/{number}/reviews",
            ctx.api_base_url,
            full_name(ctx)
        )),
    )
    .json(&review_body(review)?);
    ctx.http.request_mutation(request).await?;
    Ok(())
}

fn review_body(review: &ReviewSubmission) -> Result<Value, IssuesError> {
    if review.comments.len() > MAX_LINE_COMMENTS {
        return Err(IssuesError::Invalid(format!(
            "a review takes {MAX_LINE_COMMENTS} line comments at most"
        )));
    }
    let comments = review
        .comments
        .iter()
        .map(line_comment)
        .collect::<Result<Vec<_>, _>>()?;
    let (event, says_enough_alone) = match review.event {
        ReviewEvent::Comment => ("COMMENT", !comments.is_empty()),
        ReviewEvent::Approve => ("APPROVE", true),
        ReviewEvent::RequestChanges => ("REQUEST_CHANGES", !comments.is_empty()),
    };
    let body = if review.body.trim().is_empty() && says_enough_alone {
        ""
    } else {
        comment_text(&review.body)?
    };
    let mut sent = json!({
        "commit_id": commit(&review.head_sha)?,
        "event": event,
        "comments": comments,
    });
    if !body.is_empty() {
        sent["body"] = json!(body);
    }
    Ok(sent)
}

fn line_comment(comment: &LineComment) -> Result<Value, IssuesError> {
    if comment.path.is_empty() || comment.line == 0 {
        return Err(IssuesError::Invalid(
            "a line comment names a file and a line".into(),
        ));
    }
    let side = side_name(comment.side);
    let mut sent = json!({
        "path": comment.path,
        "line": comment.line,
        "side": side,
        "body": comment_text(&comment.body)?,
    });
    // GitHub refuses a range of one line.
    if let Some(start) = comment.start_line.filter(|start| *start != comment.line) {
        if start == 0 || start > comment.line {
            return Err(IssuesError::Invalid(
                "a line comment starts before it ends".into(),
            ));
        }
        sent["start_line"] = json!(start);
        sent["start_side"] = json!(side);
    }
    Ok(sent)
}

fn side_name(side: ThreadSide) -> &'static str {
    match side {
        ThreadSide::Old => "LEFT",
        ThreadSide::New => "RIGHT",
    }
}

pub(super) async fn comment(
    ctx: &ForgeContext,
    number: u64,
    body: &str,
) -> Result<Comment, IssuesError> {
    let body = comment_text(body)?;
    let subject = pull_id(ctx, number).await?;
    add_comment(ctx, &subject, body).await
}

pub(super) async fn reply(
    ctx: &ForgeContext,
    number: u64,
    thread: &str,
    body: &str,
) -> Result<Comment, IssuesError> {
    let body = comment_text(body)?;
    own_thread(ctx, number, thread).await?;
    let done = change(
        ctx,
        "addPullRequestReviewThreadReply(input: $input) { comment { id body createdAt url author { login avatarUrl } } }",
        "AddPullRequestReviewThreadReplyInput",
        json!({ "pullRequestReviewThreadId": thread, "body": body }),
    )
    .await?;
    written(done["comment"].clone())
}

pub(super) async fn set_resolved(
    ctx: &ForgeContext,
    number: u64,
    thread: &str,
    resolved: bool,
) -> Result<(), IssuesError> {
    own_thread(ctx, number, thread).await?;
    let (field, input_type) = if resolved {
        (
            "resolveReviewThread(input: $input) { thread { id } }",
            "ResolveReviewThreadInput",
        )
    } else {
        (
            "unresolveReviewThread(input: $input) { thread { id } }",
            "UnresolveReviewThreadInput",
        )
    };
    change(ctx, field, input_type, json!({ "threadId": thread }))
        .await
        .map(|_| ())
}

pub(super) async fn change_state(
    ctx: &ForgeContext,
    number: u64,
    change_to: PullChange,
) -> Result<(), IssuesError> {
    let id = pull_id(ctx, number).await?;
    let (field, input_type) = match change_to {
        PullChange::Close => (
            "closePullRequest(input: $input) { pullRequest { id } }",
            "ClosePullRequestInput",
        ),
        PullChange::Reopen => (
            "reopenPullRequest(input: $input) { pullRequest { id } }",
            "ReopenPullRequestInput",
        ),
        PullChange::Ready => (
            "markPullRequestReadyForReview(input: $input) { pullRequest { id } }",
            "MarkPullRequestReadyForReviewInput",
        ),
        PullChange::Draft => (
            "convertPullRequestToDraft(input: $input) { pullRequest { id } }",
            "ConvertPullRequestToDraftInput",
        ),
    };
    change(ctx, field, input_type, json!({ "pullRequestId": id }))
        .await
        .map(|_| ())
}

const ID_QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { id } }
}";

const THREAD_QUERY: &str = "
query($thread: ID!) {
  node(id: $thread) {
    ... on PullRequestReviewThread { pullRequest { number repository { nameWithOwner } } }
  }
}";

#[derive(Deserialize)]
struct Numbered {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repository {
    pull_request: Option<Identified>,
}

#[derive(Deserialize)]
struct Identified {
    id: String,
}

async fn pull_id(ctx: &ForgeContext, number: u64) -> Result<String, IssuesError> {
    let mut variables = repository_variables(ctx);
    variables["number"] = json!(graphql_number(number)?);
    let answer = ask::<Numbered>(ctx, ID_QUERY, &variables).await?;
    answer
        .data
        .and_then(|data| data.repository?.pull_request)
        .map(|pull| pull.id)
        .ok_or_else(|| refusal(answer.errors))
}

#[derive(Deserialize)]
struct Node {
    node: Option<Thread>,
}

/// Empty for an id of anything else.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    pull_request: Option<Owner>,
}

#[derive(Deserialize)]
struct Owner {
    number: u64,
    repository: Named,
}

async fn own_thread(ctx: &ForgeContext, number: u64, thread: &str) -> Result<(), IssuesError> {
    let answer = ask::<Node>(ctx, THREAD_QUERY, &json!({ "thread": thread })).await?;
    let Some(node) = answer.data.and_then(|data| data.node) else {
        return Err(refusal(answer.errors));
    };
    let owned = node.pull_request.is_some_and(|pull| {
        pull.number == number
            && pull
                .repository
                .name_with_owner
                .eq_ignore_ascii_case(&full_name(ctx))
    });
    if owned {
        Ok(())
    } else {
        Err(IssuesError::NotFound)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forge::github_query::test_support::{github, Fake};

    fn review(event: ReviewEvent, body: &str, comments: Vec<LineComment>) -> ReviewSubmission {
        ReviewSubmission {
            event,
            body: body.into(),
            head_sha: "a".repeat(40),
            comments,
        }
    }

    fn on_line(line: u32, start_line: Option<u32>) -> LineComment {
        LineComment {
            path: "src/a.rs".into(),
            line,
            start_line,
            side: ThreadSide::New,
            body: "Why?".into(),
        }
    }

    #[test]
    fn a_review_is_sent_at_the_commit_that_was_read() {
        let sent = review_body(&review(
            ReviewEvent::RequestChanges,
            "",
            vec![on_line(12, Some(10)), on_line(3, Some(3))],
        ))
        .unwrap();
        assert_eq!(
            sent,
            json!({
                "commit_id": "a".repeat(40), "event": "REQUEST_CHANGES",
                "comments": [
                    {"path": "src/a.rs", "line": 12, "side": "RIGHT", "body": "Why?", "start_line": 10, "start_side": "RIGHT"},
                    {"path": "src/a.rs", "line": 3, "side": "RIGHT", "body": "Why?"}
                ]
            })
        );
        let approval = review_body(&review(ReviewEvent::Approve, " Nice ", Vec::new())).unwrap();
        assert_eq!(approval["body"], "Nice");
    }

    #[test]
    fn a_review_that_says_nothing_is_not_sent() {
        for refused in [
            review(ReviewEvent::Comment, " ", Vec::new()),
            review(ReviewEvent::RequestChanges, "", Vec::new()),
            review(ReviewEvent::Approve, "", vec![on_line(0, None)]),
            review(ReviewEvent::Approve, "", vec![on_line(2, Some(9))]),
            ReviewSubmission {
                head_sha: "main".into(),
                ..review(ReviewEvent::Approve, "", Vec::new())
            },
        ] {
            assert!(matches!(
                review_body(&refused),
                Err(IssuesError::Invalid(_))
            ));
        }
    }

    #[tokio::test]
    async fn what_github_refuses_is_said_in_its_words() {
        let fake = github(vec![(
            "/pulls/7/reviews",
            json!({"__status": 422, "body": {
                "message": "Unprocessable Entity", "errors": ["Can not approve your own pull request"]
            }}),
        )])
        .await;
        let approval = review(ReviewEvent::Approve, "", Vec::new());
        let refused = submit_review(&fake.ctx, 7, &approval).await.unwrap_err();
        assert!(
            matches!(&refused, IssuesError::Refused(why) if why.contains("your own pull request"))
        );
    }

    async fn with_thread(number: u64, repository: &str) -> Fake {
        github(vec![
            (
                "node(id",
                json!({"data": {"node": {"pullRequest": {"number": number, "repository": {"nameWithOwner": repository}}}}}),
            ),
            (
                "addPullRequestReviewThreadReply",
                json!({"data": {"done": {"comment": {"id": "C_2", "body": "Done", "createdAt": "2026-12-01T00:00:00Z", "url": null, "author": null}}}}),
            ),
            (
                "esolveReviewThread",
                json!({"data": {"done": {"thread": {"id": "T_1"}}}}),
            ),
        ])
        .await
    }

    #[tokio::test]
    async fn answers_and_resolves_only_a_thread_of_the_pull_request() {
        let fake = with_thread(7, "Acme/Repo").await;
        let posted = reply(&fake.ctx, 7, "T_1", "Done").await.unwrap();
        assert_eq!(posted.body_markdown, "Done");
        set_resolved(&fake.ctx, 7, "T_1", true).await.unwrap();
        set_resolved(&fake.ctx, 7, "T_1", false).await.unwrap();
        assert_eq!(fake.sent(" resolveReviewThread").len(), 1);
        assert_eq!(fake.sent("unresolveReviewThread").len(), 1);

        for (number, repository) in [(8, "acme/repo"), (7, "acme/secret")] {
            let fake = with_thread(number, repository).await;
            let refused = reply(&fake.ctx, 7, "T_1", "Done").await;
            assert!(matches!(refused, Err(IssuesError::NotFound)));
            let refused = set_resolved(&fake.ctx, 7, "T_1", true).await;
            assert!(matches!(refused, Err(IssuesError::NotFound)));
            assert!(fake.sent("mutation").is_empty());
        }
    }

    #[tokio::test]
    async fn a_state_change_names_the_pull_request_of_the_repository() {
        let fake = github(vec![
            (
                "{ id } }\n",
                json!({"data": {"repository": {"pullRequest": {"id": "PR_7"}}}}),
            ),
            (
                "closePullRequest",
                json!({"data": {"done": {"pullRequest": {"id": "PR_7"}}}}),
            ),
            (
                "query($owner",
                json!({"data": {"repository": {"pullRequest": {"id": "PR_7"}}}}),
            ),
        ])
        .await;
        change_state(&fake.ctx, 7, PullChange::Close).await.unwrap();
        assert_eq!(
            fake.sent("closePullRequest")[0]["variables"]["input"],
            json!({"pullRequestId": "PR_7"})
        );
    }
}
