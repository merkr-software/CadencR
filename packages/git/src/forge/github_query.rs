//! GitHub's GraphQL as a page's issues and pull requests use it: the answer's
//! envelope, its failures by kind, and search words that stay inside one
//! repository.

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::github::{github_auth, graphql_url};
use super::issues::IssuesError;
use super::provider::{ForgeContext, ForgeError};

pub(super) const MAX_CURSOR_CHARS: usize = 512;
const MAX_SEARCH_CHARS: usize = 200;

#[derive(Deserialize)]
pub(super) struct Answer<D> {
    pub data: Option<D>,
    #[serde(default)]
    pub errors: Vec<Failure>,
}

#[derive(Deserialize)]
pub(super) struct Failure {
    #[serde(rename = "type")]
    kind: Option<String>,
    message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageInfo {
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}

impl PageInfo {
    /// Where the next page starts; `None` at the end.
    pub fn next(self) -> Option<String> {
        self.end_cursor.filter(|_| self.has_next_page)
    }
}

/// A connection's nodes. One the token may not see is null.
#[derive(Deserialize)]
pub(super) struct Nodes<T> {
    pub nodes: Vec<Option<T>>,
}

impl<T> Nodes<T> {
    pub fn seen(self) -> impl Iterator<Item = T> {
        self.nodes.into_iter().flatten()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Count {
    pub total_count: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Named {
    pub name_with_owner: String,
}

pub(super) async fn ask<D: DeserializeOwned>(
    ctx: &ForgeContext,
    query: &str,
    variables: &Value,
) -> Result<Answer<D>, IssuesError> {
    let body = json!({ "query": query, "variables": variables });
    let request = github_auth(ctx, ctx.http.post(&graphql_url(&ctx.api_base_url))).json(&body);
    Ok(ctx.http.request_json(request).await?)
}

/// Runs one mutation field and returns its payload.
pub(super) async fn change(
    ctx: &ForgeContext,
    field: &str,
    input_type: &str,
    input: Value,
) -> Result<Value, IssuesError> {
    let body = json!({
        "query": format!("mutation($input: {input_type}!) {{ done: {field} }}"),
        "variables": { "input": input },
    });
    let request = github_auth(ctx, ctx.http.post(&graphql_url(&ctx.api_base_url))).json(&body);
    let response = ctx.http.request_mutation(request).await?;
    let mut answer: Answer<Value> = serde_json::from_value(response.body)
        .map_err(|error| ForgeError::Response(format!("invalid GitHub response: {error}")))?;
    if !answer.errors.is_empty() {
        return Err(match refusal(answer.errors) {
            IssuesError::Unavailable(message) => IssuesError::Refused(message),
            other => other,
        });
    }
    let done = answer.data.as_mut().map(|data| data["done"].take());
    done.filter(|done| !done.is_null())
        .ok_or_else(|| IssuesError::Unavailable("GitHub did not say what it changed".into()))
}

/// GraphQL answers `200 OK` for failures, with their kind beside the message.
pub(super) fn refusal(errors: Vec<Failure>) -> IssuesError {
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

/// Each word quoted, so `repo:`, `org:`, `OR`… are text to find: a page cannot
/// search a repository that is not the project's.
pub(super) fn search_words(search: &str) -> String {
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

pub(super) fn check_cursor(cursor: Option<&String>) -> Result<(), IssuesError> {
    if cursor.is_some_and(|cursor| cursor.len() > MAX_CURSOR_CHARS) {
        return Err(IssuesError::BadCursor);
    }
    Ok(())
}

/// GraphQL's `Int`: no issue or pull request has a greater number.
pub(super) fn graphql_number(number: u64) -> Result<i32, IssuesError> {
    i32::try_from(number).map_err(|_| IssuesError::NotFound)
}

pub(super) fn full_name(ctx: &ForgeContext) -> String {
    format!("{}/{}", ctx.remote.owner, ctx.remote.repo)
}

pub(super) fn repository_variables(ctx: &ForgeContext) -> Value {
    json!({ "owner": ctx.remote.owner, "name": ctx.remote.repo })
}

/// A test GitHub that answers GraphQL by what the query asks, and keeps every
/// write it received.
#[cfg(test)]
pub(super) mod test_support {
    use std::sync::{Arc, Mutex};

    use axum::extract::{OriginalUri, State};
    use axum::http::{Method, StatusCode};
    use axum::{Json, Router};
    use serde_json::{json, Value};

    use crate::forge::provider::ForgeContext;
    use crate::forge::test_support::context;
    use crate::host::GitHost;

    /// What a route answers: the first entry whose text the request holds, its
    /// body or its path.
    type Answers = Vec<(&'static str, Value)>;
    type Seen = Arc<Mutex<Vec<(String, Value)>>>;

    #[derive(Clone)]
    struct Github {
        answers: Arc<Answers>,
        seen: Seen,
    }

    async fn answer(
        State(github): State<Github>,
        method: Method,
        OriginalUri(uri): OriginalUri,
        body: String,
    ) -> (StatusCode, Json<Value>) {
        let sent: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let asked = format!("{method} {uri} {body}");
        github
            .seen
            .lock()
            .unwrap()
            .push((format!("{method} {}", uri.path()), sent));
        let found = github.answers.iter().find(|(text, _)| asked.contains(text));
        match found {
            Some((_, Value::Object(fields))) if fields.contains_key("__status") => {
                let status = u16::try_from(fields["__status"].as_u64().unwrap()).unwrap();
                let body = Json(fields["body"].clone());
                (StatusCode::from_u16(status).unwrap(), body)
            }
            Some((_, value)) => (StatusCode::OK, Json(value.clone())),
            None => (StatusCode::NOT_FOUND, Json(json!({"message": asked}))),
        }
    }

    pub struct Fake {
        pub ctx: ForgeContext,
        seen: Seen,
    }

    impl Fake {
        /// The bodies sent to requests whose `METHOD /path` or body hold `text`.
        pub fn sent(&self, text: &str) -> Vec<Value> {
            let seen = self.seen.lock().unwrap();
            seen.iter()
                .filter(|(route, body)| {
                    route.contains(text) || body["query"].as_str().is_some_and(|q| q.contains(text))
                })
                .map(|(_, body)| body.clone())
                .collect()
        }
    }

    pub async fn github(answers: Answers) -> Fake {
        let seen = Seen::default();
        let app = Router::new().fallback(answer).with_state(Github {
            answers: Arc::new(answers),
            seen: seen.clone(),
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        Fake {
            ctx: context(base, GitHost::GitHub),
            seen,
        }
    }
}
