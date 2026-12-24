//! GitHub's issues, over GraphQL only. REST lists pull requests among them, so
//! a page of 30 can hold two issues, or none; it answers a renamed repository
//! with a redirect, which [`ForgeHttp`](super::super::ForgeHttp) never follows;
//! and its search spends a small quota whose exhaustion pauses the whole host.

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    Issue, IssueDetail, IssueFilter, IssueLabel, IssuePage, IssueState, IssueUser, IssuesError,
    MAX_CURSOR_CHARS, MAX_SEARCH_CHARS, PAGE_SIZE,
};
use crate::domain::git::forge::github::{github_auth, graphql_url};
use crate::domain::git::forge::provider::ForgeContext;

const ISSUE_FIELDS: &str = "
fragment IssueFields on Issue {
  number
  title
  state
  url
  createdAt
  updatedAt
  repository { nameWithOwner }
  author { login avatarUrl }
  assignees(first: 10) { nodes { login avatarUrl } }
  labels(first: 20) { nodes { name color } }
  milestone { title }
  comments { totalCount }
}";

const LIST_QUERY: &str = "
query($owner: String!, $name: String!, $first: Int!, $cursor: String, $states: [IssueState!], $labels: [String!]) {
  repository(owner: $owner, name: $name) {
    issues(first: $first, after: $cursor, states: $states, labels: $labels, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...IssueFields }
    }
  }
}";

const SEARCH_QUERY: &str = "
query($owner: String!, $name: String!, $first: Int!, $cursor: String, $search: String!) {
  repository(owner: $owner, name: $name) { nameWithOwner }
  search(type: ISSUE, query: $search, first: $first, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ...IssueFields }
  }
}";

const DETAIL_QUERY: &str = "
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { ...IssueFields body }
  }
}";

pub(super) async fn list(
    ctx: &ForgeContext,
    filter: &IssueFilter,
) -> Result<IssuePage, IssuesError> {
    if filter
        .cursor
        .as_ref()
        .is_some_and(|cursor| cursor.len() > MAX_CURSOR_CHARS)
    {
        return Err(IssuesError::BadCursor);
    }
    let words = search_words(&filter.search);
    let found = if words.is_empty() && !filter.assigned_to_me {
        let answer: Answer<Listed> = ask(ctx, LIST_QUERY, list_variables(ctx, filter)).await?;
        let (repository, errors) = answer.repository()?;
        readable(repository.issues, errors)?
    } else {
        search(ctx, filter, &words).await?
    };
    Ok(IssuePage {
        repository: full_name(ctx),
        issues: found.nodes.into_iter().flatten().map(Issue::from).collect(),
        next_cursor: found
            .page_info
            .end_cursor
            .filter(|_| found.page_info.has_next_page),
    })
}

/// GitHub follows a rename when it resolves a repository, but finds nothing
/// under its old name: the search is then made again with the current one.
async fn search(
    ctx: &ForgeContext,
    filter: &IssueFilter,
    words: &str,
) -> Result<Connection, IssuesError> {
    let asked = full_name(ctx);
    let (current, found) = search_in(ctx, filter, words, &asked).await?;
    if current.eq_ignore_ascii_case(&asked) {
        return Ok(found);
    }
    Ok(search_in(ctx, filter, words, &current).await?.1)
}

/// What a search of `repository` finds, and the name it has now.
async fn search_in(
    ctx: &ForgeContext,
    filter: &IssueFilter,
    words: &str,
    repository: &str,
) -> Result<(String, Connection), IssuesError> {
    let mut variables = page_variables(ctx, filter);
    variables["search"] = json!(search_terms(repository, words, filter));
    let mut answer: Answer<Named> = ask(ctx, SEARCH_QUERY, variables).await?;
    let found = answer.data.as_mut().and_then(|data| data.search.take());
    let (repository, errors) = answer.repository()?;
    let current = repository.name_with_owner;
    let Some(found) = found else {
        return Err(refusal(errors));
    };
    let mut found = readable(found, errors)?;
    // A second lock behind `search_words`: nothing from another repository.
    found.nodes.retain(|node| {
        node.as_ref().is_some_and(|node| {
            let name = &node.repository.name_with_owner;
            name.eq_ignore_ascii_case(&current)
        })
    });
    Ok((current, found))
}

pub(super) async fn detail(ctx: &ForgeContext, number: u64) -> Result<IssueDetail, IssuesError> {
    // GraphQL's `Int`: no issue has a greater number.
    let number = i32::try_from(number).map_err(|_| IssuesError::NotFound)?;
    let mut variables = repository_variables(ctx);
    variables["number"] = json!(number);
    let mut answer: Answer<Single> = ask(ctx, DETAIL_QUERY, variables).await?;
    let errors = std::mem::take(&mut answer.errors);
    let Some(found) = answer.data.and_then(|data| data.repository?.issue) else {
        return Err(refusal(errors));
    };
    Ok(IssueDetail {
        issue: found.issue.into(),
        body_markdown: found.body,
    })
}

async fn ask<T: DeserializeOwned>(
    ctx: &ForgeContext,
    query: &str,
    variables: Value,
) -> Result<Answer<T>, IssuesError> {
    let body = json!({ "query": format!("{query}{ISSUE_FIELDS}"), "variables": variables });
    let request = github_auth(ctx, ctx.http.post(&graphql_url(&ctx.api_base_url))).json(&body);
    Ok(ctx.http.request_json(request).await?)
}

fn full_name(ctx: &ForgeContext) -> String {
    format!("{}/{}", ctx.remote.owner, ctx.remote.repo)
}

fn repository_variables(ctx: &ForgeContext) -> Value {
    json!({ "owner": ctx.remote.owner, "name": ctx.remote.repo })
}

fn page_variables(ctx: &ForgeContext, filter: &IssueFilter) -> Value {
    let mut variables = repository_variables(ctx);
    variables["first"] = json!(PAGE_SIZE);
    variables["cursor"] = json!(filter.cursor);
    variables
}

fn list_variables(ctx: &ForgeContext, filter: &IssueFilter) -> Value {
    let mut variables = page_variables(ctx, filter);
    variables["states"] = json!(filter.state.map(|state| match state {
        IssueState::Open => ["OPEN"],
        IssueState::Closed => ["CLOSED"],
    }));
    variables["labels"] = json!(filter.label.as_ref().map(|label| [label]));
    variables
}

fn search_terms(repository: &str, words: &str, filter: &IssueFilter) -> String {
    let mut terms = vec![format!("repo:{repository}"), "is:issue".into()];
    match filter.state {
        Some(IssueState::Open) => terms.push("state:open".into()),
        Some(IssueState::Closed) => terms.push("state:closed".into()),
        None => {}
    }
    if filter.assigned_to_me {
        terms.push("assignee:@me".into());
    }
    if let Some(label) = &filter.label {
        terms.push(format!("label:\"{}\"", label.replace(['"', '\\'], " ")));
    }
    terms.push("sort:updated-desc".into());
    if !words.is_empty() {
        terms.push(words.to_string());
    }
    terms.join(" ")
}

/// Each word quoted, so `repo:`, `org:`, `OR`… are text to find: a page cannot
/// search a repository that is not the project's.
fn search_words(search: &str) -> String {
    let text: String = search
        .chars()
        .take(MAX_SEARCH_CHARS)
        .map(|c| if matches!(c, '"' | '\\') { ' ' } else { c })
        .collect();
    text.split_whitespace()
        .map(|word| format!("\"{word}\""))
        .collect::<Vec<_>>()
        .join(" ")
}

/// GraphQL answers `200 OK` for failures, with their kind beside the message.
fn refusal(errors: Vec<Failure>) -> IssuesError {
    let Some(Failure { kind, message }) = errors.into_iter().next() else {
        return IssuesError::NotFound;
    };
    match kind.as_deref() {
        Some("NOT_FOUND") => IssuesError::NotFound,
        Some("RATE_LIMITED" | "RATE_LIMIT") => IssuesError::RateLimited(message),
        Some("FORBIDDEN" | "INSUFFICIENT_SCOPES") => IssuesError::Rejected(message),
        Some("INVALID_CURSOR_ARGUMENTS") => IssuesError::BadCursor,
        _ => IssuesError::Unavailable(message),
    }
}

#[derive(Deserialize)]
struct Answer<T> {
    data: Option<Data<T>>,
    #[serde(default)]
    errors: Vec<Failure>,
}

impl<T> Answer<T> {
    /// The repository, and the errors about what is missing in it.
    fn repository(self) -> Result<(T, Vec<Failure>), IssuesError> {
        match self.data.and_then(|data| data.repository) {
            Some(repository) => Ok((repository, self.errors)),
            None => Err(refusal(self.errors)),
        }
    }
}

/// A token that may see the repository but not its issues gets nulls in their
/// place, beside the errors: a refusal, not an empty list.
fn readable(found: Connection, errors: Vec<Failure>) -> Result<Connection, IssuesError> {
    if !errors.is_empty() && found.nodes.iter().all(Option::is_none) {
        return Err(refusal(errors));
    }
    Ok(found)
}

#[derive(Deserialize)]
struct Failure {
    #[serde(rename = "type")]
    kind: Option<String>,
    message: String,
}

#[derive(Deserialize)]
struct Data<T> {
    repository: Option<T>,
    search: Option<Connection>,
}

#[derive(Deserialize)]
struct Listed {
    issues: Connection,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Named {
    name_with_owner: String,
}

#[derive(Deserialize)]
struct Single {
    issue: Option<WithBody>,
}

#[derive(Deserialize)]
struct WithBody {
    #[serde(flatten)]
    issue: Node,
    body: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    page_info: PageInfo,
    nodes: Vec<Option<Node>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    has_next_page: bool,
    end_cursor: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Node {
    number: u64,
    title: String,
    state: String,
    url: String,
    created_at: String,
    updated_at: String,
    repository: Named,
    author: Option<IssueUser>,
    assignees: Nodes<IssueUser>,
    labels: Option<Nodes<IssueLabel>>,
    milestone: Option<Milestone>,
    comments: Count,
}

#[derive(Deserialize)]
struct Nodes<T> {
    nodes: Vec<Option<T>>,
}

#[derive(Deserialize)]
struct Milestone {
    title: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Count {
    total_count: u32,
}

impl From<Node> for Issue {
    fn from(node: Node) -> Self {
        let labels = node.labels.map_or_else(Vec::new, |labels| labels.nodes);
        Self {
            number: node.number,
            title: node.title,
            state: if node.state == "CLOSED" {
                IssueState::Closed
            } else {
                IssueState::Open
            },
            url: node.url,
            author: node.author,
            assignees: node.assignees.nodes.into_iter().flatten().collect(),
            labels: labels.into_iter().flatten().collect(),
            milestone: node.milestone.map(|milestone| milestone.title),
            comments: node.comments.total_count,
            created_at: node.created_at,
            updated_at: node.updated_at,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use axum::{routing::post, Json, Router};

    use super::*;
    use crate::domain::git::forge::test_support::{context, json_fixture_server};
    use crate::domain::git::host::GitHost;

    fn filter(search: &str, cursor: Option<&str>) -> IssueFilter {
        IssueFilter {
            state: Some(IssueState::Closed),
            search: search.into(),
            assigned_to_me: false,
            label: Some("bug".into()),
            cursor: cursor.map(str::to_string),
        }
    }

    fn issue(number: u64, repository: &str) -> Value {
        json!({
            "number": number, "title": "Crash", "state": "CLOSED",
            "url": format!("https://github.com/{repository}/issues/{number}"),
            "createdAt": "2026-12-01T00:00:00Z", "updatedAt": "2026-12-02T00:00:00Z",
            "repository": {"nameWithOwner": repository},
            "author": null, "assignees": {"nodes": [{"login": "ada", "avatarUrl": "https://a.test/1"}]},
            "labels": {"nodes": [{"name": "bug", "color": "d73a4a"}]},
            "milestone": {"title": "v1"}, "comments": {"totalCount": 2}
        })
    }

    fn connection(nodes: Vec<Value>, has_next: bool) -> Value {
        json!({ "pageInfo": {"hasNextPage": has_next, "endCursor": "Y3Vyc29y"}, "nodes": nodes })
    }

    async fn answering(body: Value) -> ForgeContext {
        let base = json_fixture_server(HashMap::from([("/graphql".into(), body)])).await;
        context(base, GitHost::GitHub)
    }

    fn numbers(page: &IssuePage) -> Vec<u64> {
        page.issues.iter().map(|issue| issue.number).collect()
    }

    #[tokio::test]
    async fn reads_a_page_of_issues_and_where_the_next_one_starts() {
        let listed = async |has_next: bool| {
            let nodes = vec![issue(7, "acme/repo"), Value::Null];
            let body = json!({"data": {"repository": {"issues": connection(nodes, has_next)}}});
            list(&answering(body).await, &filter("", None)).await
        };
        let page = listed(true).await.unwrap();
        assert_eq!(page.repository, "acme/repo");
        assert_eq!(page.next_cursor.as_deref(), Some("Y3Vyc29y"));
        assert_eq!(numbers(&page), [7]);
        let issue = &page.issues[0];
        assert_eq!((issue.state, issue.comments), (IssueState::Closed, 2));
        assert!(issue.author.is_none());
        assert_eq!(
            issue.assignees[0].avatar_url.as_deref(),
            Some("https://a.test/1")
        );
        assert_eq!(issue.labels[0].name, "bug");
        assert_eq!(listed(false).await.unwrap().next_cursor, None);
    }

    #[tokio::test]
    async fn asks_for_the_filters_and_the_cursor() {
        let ctx = context("https://api.github.com".into(), GitHost::GitHub);
        assert_eq!(
            list_variables(&ctx, &filter("", Some("abc"))),
            json!({"owner": "acme", "name": "repo", "first": 30, "cursor": "abc",
                   "states": ["CLOSED"], "labels": ["bug"]})
        );
        let long = "x".repeat(MAX_CURSOR_CHARS + 1);
        for search in ["", "crash"] {
            let refused = list(&ctx, &filter(search, Some(&long))).await;
            assert!(matches!(refused, Err(IssuesError::BadCursor)));
        }
    }

    #[tokio::test]
    async fn reads_one_issue_and_never_a_pull_request() {
        let mut found = issue(1, "acme/repo");
        found["body"] = json!("**Broken**");
        let ctx = answering(json!({"data": {"repository": {"issue": found}}})).await;
        let one = detail(&ctx, 1).await.unwrap();
        assert_eq!(one.body_markdown, "**Broken**");
        assert_eq!(one.issue.number, 1);
        assert!(matches!(
            detail(&ctx, u64::from(u32::MAX)).await,
            Err(IssuesError::NotFound)
        ));
        // What GitHub answers for the number of a pull request, or of nothing.
        let ctx = answering(json!({
            "data": {"repository": {"issue": null}},
            "errors": [{"type": "NOT_FOUND", "message": "Could not resolve to an Issue"}]
        }))
        .await;
        assert!(matches!(detail(&ctx, 2).await, Err(IssuesError::NotFound)));
    }

    #[tokio::test]
    async fn a_search_never_leaves_the_projects_repository() {
        assert_eq!(
            search_words("crash repo:acme/secret \"OR\" org:acme"),
            r#""crash" "repo:acme/secret" "OR" "org:acme""#
        );
        assert_eq!(
            search_terms("acme/repo", &search_words("a b"), &filter("", None)),
            r#"repo:acme/repo is:issue state:closed label:"bug" sort:updated-desc "a" "b""#
        );
        let nodes = vec![issue(1, "Acme/Repo"), issue(7, "acme/secret")];
        let ctx = answering(json!({"data": {
            "repository": {"nameWithOwner": "Acme/Repo"}, "search": connection(nodes, true)
        }}))
        .await;
        let found = list(&ctx, &filter("crash", None)).await.unwrap();
        assert_eq!(numbers(&found), [1]);
        assert_eq!(found.next_cursor.as_deref(), Some("Y3Vyc29y"));
    }

    /// The remote still has the old name, and `repo:` finds nothing under it.
    #[tokio::test]
    async fn a_renamed_repository_is_searched_under_its_current_name() {
        async fn github(Json(body): Json<Value>) -> Json<Value> {
            let search = body["variables"]["search"].as_str().unwrap();
            let nodes = if search.contains("repo:acme/renamed ") {
                vec![issue(3, "acme/renamed")]
            } else {
                Vec::new()
            };
            Json(json!({"data": {
                "repository": {"nameWithOwner": "acme/renamed"}, "search": connection(nodes, false)
            }}))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/graphql", post(github));
        tokio::spawn(async move { axum::serve(listener, app).await });
        let ctx = context(base, GitHost::GitHub);
        let found = list(&ctx, &filter("crash", None)).await.unwrap();
        assert_eq!(numbers(&found), [3]);
    }

    #[tokio::test]
    async fn issues_the_token_may_not_read_are_a_refusal_not_an_empty_list() {
        let ctx = answering(json!({
            "data": {
                "repository": {
                    "nameWithOwner": "acme/repo", "issues": connection(vec![Value::Null], false)
                },
                "search": connection(vec![Value::Null], false)
            },
            "errors": [{"type": "FORBIDDEN", "message": "Resource not accessible"}]
        }))
        .await;
        for search in ["", "crash"] {
            let refused = list(&ctx, &filter(search, None)).await;
            assert!(matches!(refused, Err(IssuesError::Rejected(_))), "{search}");
        }
    }

    #[tokio::test]
    async fn a_failure_keeps_its_kind() {
        let failed = async |kind: &str| {
            let ctx = answering(json!({
                "data": {"repository": null},
                "errors": [{"type": kind, "message": "why"}]
            }))
            .await;
            list(&ctx, &filter("", None)).await.unwrap_err()
        };
        assert!(matches!(failed("NOT_FOUND").await, IssuesError::NotFound));
        assert!(matches!(
            failed("RATE_LIMITED").await,
            IssuesError::RateLimited(_)
        ));
        assert!(matches!(
            failed("FORBIDDEN").await,
            IssuesError::Rejected(_)
        ));
        assert!(matches!(
            failed("INVALID_CURSOR_ARGUMENTS").await,
            IssuesError::BadCursor
        ));
        assert!(matches!(
            failed("SERVICE_UNAVAILABLE").await,
            IssuesError::Unavailable(_)
        ));
    }
}
