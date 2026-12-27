//! A repository's pull requests: what involves the connected account first,
//! whatever their age, then the most recently updated.

use std::collections::HashSet;

use serde::Deserialize;
use serde_json::{json, Value};

use super::node::{PullNode, PULL_FIELDS};
use super::{Pull, PullFilter, PullPage, PullStateFilter, PAGE_SIZE};
use crate::forge::github_query::{
    ask, check_cursor, full_name, refusal, repository_variables, search_words, Answer, Failure,
    Nodes, PageInfo,
};
use crate::forge::issues::IssuesError;
use crate::forge::provider::ForgeContext;

const LIST_QUERY: &str = "
query($owner: String!, $name: String!, $first: Int!, $cursor: String, $states: [PullRequestState!]) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    found: pullRequests(first: $first, after: $cursor, states: $states, orderBy: {field: UPDATED_AT, direction: DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes { ...PullFields }
    }
  }
}";

const SEARCH_QUERY: &str = "
query($first: Int!, $cursor: String, $search: String!) {
  viewer { login }
  found: search(type: ISSUE, query: $search, first: $first, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ...PullFields }
  }
}";

const INBOX_QUERY: &str = "
query($first: Int!, $requested: String!, $mine: String!, $reviewed: String!) {
  viewer { login }
  requested: search(type: ISSUE, query: $requested, first: $first) { nodes { ...PullFields } }
  mine: search(type: ISSUE, query: $mine, first: $first) {
    nodes { ...PullFields ... on PullRequest { reviewThreads(last: 50) { nodes { isResolved } } } }
  }
  reviewed: search(type: ISSUE, query: $reviewed, first: $first) { nodes { ...PullFields } }
}";

#[derive(Deserialize)]
struct Viewer {
    login: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    page_info: PageInfo,
    #[serde(flatten)]
    nodes: Nodes<PullNode>,
}

#[derive(Deserialize)]
struct Listed {
    viewer: Viewer,
    repository: Option<Found>,
}

#[derive(Deserialize)]
struct Found {
    found: Option<Connection>,
}

#[derive(Deserialize)]
struct Searched {
    viewer: Viewer,
    found: Option<Connection>,
}

#[derive(Deserialize)]
struct Inbox {
    viewer: Viewer,
    requested: Option<Nodes<PullNode>>,
    mine: Option<Nodes<PullNode>>,
    reviewed: Option<Nodes<PullNode>>,
}

/// One answer: whose it is, what it holds and where the next one starts.
struct Read {
    viewer: String,
    pulls: Vec<Pull>,
    next: Option<String>,
}

pub(super) async fn list(ctx: &ForgeContext, filter: &PullFilter) -> Result<PullPage, IssuesError> {
    check_cursor(filter.cursor.as_ref())?;
    let words = search_words(&filter.search);
    let read = if filter.inbox {
        inbox(ctx).await?
    } else if !words.is_empty() {
        search(ctx, filter, &words).await?
    } else if filter.state == PullStateFilter::Open && filter.cursor.is_none() {
        let (mut first, recent) = tokio::try_join!(inbox(ctx), recent(ctx, filter))?;
        first.pulls.extend(recent.pulls);
        first.next = recent.next;
        first
    } else {
        recent(ctx, filter).await?
    };
    let mut seen = HashSet::new();
    Ok(PullPage {
        repository: full_name(ctx),
        viewer: read.viewer,
        pulls: read
            .pulls
            .into_iter()
            .filter(|pull| seen.insert(pull.number))
            .collect(),
        next_cursor: read.next,
    })
}

async fn recent(ctx: &ForgeContext, filter: &PullFilter) -> Result<Read, IssuesError> {
    let mut variables = repository_variables(ctx);
    variables["first"] = json!(PAGE_SIZE);
    variables["cursor"] = json!(filter.cursor);
    variables["states"] = json!(match filter.state {
        PullStateFilter::Open => ["OPEN"],
        PullStateFilter::Merged => ["MERGED"],
        PullStateFilter::Closed => ["CLOSED"],
    });
    let Answer { data, errors } = ask::<Listed>(ctx, &with_fields(LIST_QUERY), &variables).await?;
    let Some(data) = data else {
        return Err(refusal(errors));
    };
    page(
        ctx,
        data.viewer,
        data.repository.and_then(|found| found.found),
        errors,
    )
}

async fn search(ctx: &ForgeContext, filter: &PullFilter, words: &str) -> Result<Read, IssuesError> {
    let state = match filter.state {
        PullStateFilter::Open => "is:open",
        PullStateFilter::Merged => "is:merged",
        PullStateFilter::Closed => "is:closed is:unmerged",
    };
    let variables = json!({
        "first": PAGE_SIZE,
        "cursor": filter.cursor,
        "search": terms(ctx, &format!("{state} {words}")),
    });
    let Answer { data, errors } =
        ask::<Searched>(ctx, &with_fields(SEARCH_QUERY), &variables).await?;
    let Some(data) = data else {
        return Err(refusal(errors));
    };
    page(ctx, data.viewer, data.found, errors)
}

async fn inbox(ctx: &ForgeContext) -> Result<Read, IssuesError> {
    let variables = json!({
        "first": PAGE_SIZE,
        "requested": terms(ctx, "is:open review-requested:@me"),
        "mine": terms(ctx, "is:open author:@me"),
        "reviewed": terms(ctx, "is:open reviewed-by:@me -author:@me"),
    });
    let Answer { data, errors } = ask::<Inbox>(ctx, &with_fields(INBOX_QUERY), &variables).await?;
    let Some(data) = data else {
        return Err(refusal(errors));
    };
    let mut pulls = Vec::new();
    // GitHub's own field names a person asked by name; the search also finds
    // one asked through a team.
    let requested = readable(ctx, data.requested, &errors);
    let mine = readable(ctx, data.mine, &errors);
    let reviewed = readable(ctx, data.reviewed, &errors);
    let (Some(requested), Some(mine), Some(reviewed)) = (requested, mine, reviewed) else {
        return Err(refusal(errors));
    };
    pulls.extend(requested.into_iter().map(|mut pull| {
        pull.viewer.review_requested = true;
        pull
    }));
    pulls.extend(mine);
    pulls.extend(reviewed);
    Ok(Read {
        viewer: data.viewer.login,
        pulls,
        next: None,
    })
}

fn page(
    ctx: &ForgeContext,
    viewer: Viewer,
    found: Option<Connection>,
    errors: Vec<Failure>,
) -> Result<Read, IssuesError> {
    let Some(found) = found else {
        return Err(refusal(errors));
    };
    let next = found.page_info.next();
    let pulls = readable(ctx, Some(found.nodes), &errors).ok_or_else(|| refusal(errors))?;
    Ok(Read {
        viewer: viewer.login,
        pulls,
        next,
    })
}

/// What the token may see. Nulls beside errors, and nothing else, is a refusal
/// rather than an empty list. A second lock behind [`search_words`]: nothing
/// from another repository.
fn readable(
    ctx: &ForgeContext,
    found: Option<Nodes<PullNode>>,
    errors: &[Failure],
) -> Option<Vec<Pull>> {
    let found = found?;
    if !errors.is_empty() && found.nodes.iter().all(Option::is_none) {
        return None;
    }
    let name = full_name(ctx);
    let pulls = found
        .seen()
        .filter(|node| node.repository.name_with_owner.eq_ignore_ascii_case(&name))
        .map(PullNode::into_pull);
    Some(pulls.collect())
}

fn with_fields(query: &str) -> String {
    format!("{query}{PULL_FIELDS}")
}

fn terms(ctx: &ForgeContext, terms: &str) -> Value {
    json!(format!(
        "repo:{} is:pr sort:updated-desc {terms}",
        full_name(ctx)
    ))
}

#[cfg(test)]
mod tests {
    use super::super::node::test_support::pull_node;
    use super::*;
    use crate::forge::github_query::test_support::{github, Fake};

    fn filter(state: PullStateFilter, search: &str) -> PullFilter {
        PullFilter {
            state,
            search: search.into(),
            inbox: false,
            cursor: None,
        }
    }

    fn connection(nodes: Vec<Value>) -> Value {
        json!({"pageInfo": {"hasNextPage": true, "endCursor": "next"}, "nodes": nodes})
    }

    async fn forge() -> Fake {
        let other = pull_node(9, json!({"repository": {"nameWithOwner": "acme/secret"}}));
        github(vec![
            (
                "requested: search",
                json!({"data": {
                    "viewer": {"login": "me"},
                    "requested": {"nodes": [pull_node(3, json!({})), other, null]},
                    "mine": {"nodes": [pull_node(5, json!({"viewerDidAuthor": true, "reviewThreads": {"nodes": [{"isResolved": false}]}}))]},
                    "reviewed": {"nodes": []}
                }}),
            ),
            (
                "found: pullRequests",
                json!({"data": {"viewer": {"login": "me"}, "repository": {
                    "found": connection(vec![pull_node(8, json!({})), pull_node(5, json!({}))])
                }}}),
            ),
            (
                "found: search",
                json!({"data": {"viewer": {"login": "me"}, "found": connection(vec![pull_node(8, json!({}))])}}),
            ),
        ])
        .await
    }

    fn numbers(page: &PullPage) -> Vec<u64> {
        page.pulls.iter().map(|pull| pull.number).collect()
    }

    #[tokio::test]
    async fn the_first_open_page_starts_with_what_involves_the_viewer() {
        let fake = forge().await;
        let page = list(&fake.ctx, &filter(PullStateFilter::Open, ""))
            .await
            .unwrap();
        assert_eq!(numbers(&page), [3, 5, 8]);
        assert_eq!(page.viewer, "me");
        assert_eq!(page.next_cursor.as_deref(), Some("next"));
        assert!(page.pulls[0].viewer.review_requested);
        // The version with its threads won over the plain one.
        assert_eq!(page.pulls[1].unresolved_threads, Some(1));
    }

    #[tokio::test]
    async fn a_search_never_leaves_the_repository() {
        let fake = forge().await;
        let page = list(
            &fake.ctx,
            &filter(PullStateFilter::Closed, "port repo:acme/secret"),
        )
        .await
        .unwrap();
        assert_eq!(numbers(&page), [8]);
        assert_eq!(
            fake.sent("found: search")[0]["variables"]["search"],
            r#"repo:acme/repo is:pr sort:updated-desc is:closed is:unmerged "port" "repo:acme/secret""#
        );
    }

    #[tokio::test]
    async fn the_inbox_reads_nothing_else_and_closed_ones_have_none() {
        let fake = forge().await;
        let mut asked = filter(PullStateFilter::Open, "");
        asked.inbox = true;
        assert_eq!(numbers(&list(&fake.ctx, &asked).await.unwrap()), [3, 5]);
        assert!(fake.sent("found:").is_empty());
        list(&fake.ctx, &filter(PullStateFilter::Merged, ""))
            .await
            .unwrap();
        assert_eq!(fake.sent("requested:").len(), 1);
        assert_eq!(
            fake.sent("found: pullRequests")[0]["variables"]["states"],
            json!(["MERGED"])
        );
    }

    #[tokio::test]
    async fn pull_requests_the_token_may_not_read_are_a_refusal() {
        let fake = github(vec![(
            "found: pullRequests",
            json!({
                "data": {"viewer": {"login": "me"}, "repository": {"found": connection(vec![Value::Null])}},
                "errors": [{"type": "FORBIDDEN", "message": "Resource not accessible"}]
            }),
        )])
        .await;
        let refused = list(&fake.ctx, &filter(PullStateFilter::Merged, "")).await;
        assert!(matches!(refused, Err(IssuesError::Rejected(_))));
    }
}
