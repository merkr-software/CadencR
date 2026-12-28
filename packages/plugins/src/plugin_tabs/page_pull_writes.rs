//! What a page writes to a pull request, as the connected account
//! (`docs/CUSTOM_TABS.md` §11.3): `pulls:write`, and `pulls:merge` to merge.
//! 422 `PULLS_REFUSED` carries the forge's own words, 400 `PULLS_INVALID` what
//! no forge would take.

use axum::extract::{FromRequestParts, Json, Path, Query, State};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::Router;
use serde::Deserialize;
use utoipa::ToSchema;

use super::grants::Place;
use super::page_forge::{PluginCommentText, RepositoryQuery};
use super::page_issues::PluginComment;
use super::page_pulls::{coded, granted, plugin_page_pull_merge_status_handler};
use super::principal::PluginPrincipal;
use crate::error::AppError;
use crate::state::PluginsState;
use cadencr_git::forge::merging::{MergeChoice, PrMergeResponse};
use cadencr_git::forge::pulls::{PullChange, PullRef, ReviewSubmission};

/// Set by the desktop once the user confirmed what is about to be merged. A
/// page cannot set a header: without it the request never went past them.
pub const CONFIRMED_HEADER: &str = "x-cadencr-confirmed";

/// Proof that the user confirmed the request in a visible Cadencr page,
/// whatever the page's own view said. Native backend processes (`is_process`)
/// hold the raw plugin token and bypass the desktop broker, so they can never
/// satisfy this check.
pub struct Confirmed;

impl<S: Send + Sync> FromRequestParts<S> for Confirmed {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, _state: &S) -> Result<Self, Self::Rejection> {
        let Some(principal) = parts.extensions.get::<PluginPrincipal>() else {
            return Err(AppError::coded(
                StatusCode::PRECONDITION_REQUIRED,
                "PULLS_CONFIRMATION_REQUIRED",
                "the user has to confirm this merge in Cadencr first",
            ));
        };
        if principal.is_process || !matches!(principal.place, Place::Page) {
            return Err(AppError::coded(
                StatusCode::PRECONDITION_REQUIRED,
                "PULLS_CONFIRMATION_REQUIRED",
                "only a visible page confirmed in Cadencr can merge a pull request",
            ));
        }
        let confirmed = parts.headers.get(CONFIRMED_HEADER);
        if confirmed.is_some_and(|value| value == "merge") {
            return Ok(Self);
        }
        Err(AppError::coded(
            StatusCode::PRECONDITION_REQUIRED,
            "PULLS_CONFIRMATION_REQUIRED",
            "the user has to confirm this merge in Cadencr first",
        ))
    }
}

pub fn pull_write_router() -> Router<PluginsState> {
    let own = |path: &str| format!("/api/plugin-tabs/self/pulls/{{number}}{path}");
    Router::new()
        .route(&own("/reviews"), post(plugin_page_pull_review_handler))
        .route(&own("/comments"), post(plugin_page_pull_comment_handler))
        .route(&own("/threads/reply"), post(plugin_page_pull_reply_handler))
        .route(
            &own("/threads/resolved"),
            put(plugin_page_pull_resolved_handler),
        )
        .route(&own("/state"), put(plugin_page_pull_state_handler))
        .route(
            &own("/merge"),
            get(plugin_page_pull_merge_status_handler)
                .post(plugin_page_pull_merge_handler)
                .delete(plugin_page_pull_cancel_merge_handler),
        )
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginThreadReply {
    /// The `id` of a thread of this pull request.
    pub thread: String,
    pub body: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginThreadResolution {
    pub thread: String,
    pub resolved: bool,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginPullChange {
    pub change: PullChange,
}

/// Submit a review with its line comments, in one go (plugin token,
/// `pulls:write`).
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/pulls/{number}/reviews",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = ReviewSubmission,
    responses((status = 204, description = "Submitted"))
)]
pub async fn plugin_page_pull_review_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(review): Json<ReviewSubmission>,
) -> Result<StatusCode, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let sent = PullRef { ctx, number }.submit_review(&review).await;
    sent.map(|()| StatusCode::NO_CONTENT).map_err(coded)
}

/// Comment on the pull request as a whole (plugin token, `pulls:write`).
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/pulls/{number}/comments",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginCommentText,
    responses((status = 200, body = PluginComment))
)]
pub async fn plugin_page_pull_comment_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(comment): Json<PluginCommentText>,
) -> Result<Json<PluginComment>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let posted = PullRef { ctx, number }.comment(&comment.body).await;
    posted.map(Json).map_err(coded)
}

/// Answer in a thread (plugin token, `pulls:write`). 404 `PULLS_NOT_FOUND` for
/// a thread of another pull request.
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/pulls/{number}/threads/reply",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginThreadReply,
    responses((status = 200, body = PluginComment))
)]
pub async fn plugin_page_pull_reply_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(reply): Json<PluginThreadReply>,
) -> Result<Json<PluginComment>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let posted = PullRef { ctx, number }
        .reply(&reply.thread, &reply.body)
        .await;
    posted.map(Json).map_err(coded)
}

/// Resolve a thread or open it again (plugin token, `pulls:write`).
#[utoipa::path(
    put,
    path = "/api/plugin-tabs/self/pulls/{number}/threads/resolved",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginThreadResolution,
    responses((status = 204, description = "Changed"))
)]
pub async fn plugin_page_pull_resolved_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(change): Json<PluginThreadResolution>,
) -> Result<StatusCode, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let changed = PullRef { ctx, number }
        .set_resolved(&change.thread, change.resolved)
        .await;
    changed.map(|()| StatusCode::NO_CONTENT).map_err(coded)
}

/// Close it, reopen it, mark it ready or make it a draft again (plugin token,
/// `pulls:write`).
#[utoipa::path(
    put,
    path = "/api/plugin-tabs/self/pulls/{number}/state",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = PluginPullChange,
    responses((status = 204, description = "Changed"))
)]
pub async fn plugin_page_pull_state_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(change): Json<PluginPullChange>,
) -> Result<StatusCode, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let changed = PullRef { ctx, number }.change(change.change).await;
    changed.map(|()| StatusCode::NO_CONTENT).map_err(coded)
}

/// Merge it, or have the forge do so once it is ready (plugin token,
/// `pulls:merge`), after the user confirmed it in Cadencr: 428
/// `PULLS_CONFIRMATION_REQUIRED` otherwise. 422 `PULLS_REFUSED` when the head is not the one the user
/// confirmed, or the action is no longer offered.
#[utoipa::path(
    post,
    path = "/api/plugin-tabs/self/pulls/{number}/merge",
    params(("number" = u64, Path,), RepositoryQuery),
    request_body = MergeChoice,
    responses((status = 200, body = PrMergeResponse))
)]
pub async fn plugin_page_pull_merge_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    _confirmed: Confirmed,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
    Json(choice): Json<MergeChoice>,
) -> Result<Json<PrMergeResponse>, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let merged = PullRef { ctx, number }.merge(&choice).await;
    merged.map(Json).map_err(coded)
}

/// Take it off auto-merge or out of the merge queue (plugin token,
/// `pulls:merge`).
#[utoipa::path(
    delete,
    path = "/api/plugin-tabs/self/pulls/{number}/merge",
    params(("number" = u64, Path,), RepositoryQuery),
    responses((status = 204, description = "Cancelled"))
)]
pub async fn plugin_page_pull_cancel_merge_handler(
    State(state): State<PluginsState>,
    principal: PluginPrincipal,
    Path(number): Path<u64>,
    Query(query): Query<RepositoryQuery>,
) -> Result<StatusCode, AppError> {
    let ctx = &granted(&state, &principal, &query).await?;
    let cancelled = PullRef { ctx, number }.cancel_merge().await;
    cancelled.map(|()| StatusCode::NO_CONTENT).map_err(coded)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_tabs::grants::Conversation;
    use axum::http::Request;

    fn principal(place: Place, is_process: bool) -> PluginPrincipal {
        PluginPrincipal {
            plugin_id: "github-issues".into(),
            place,
            permissions_hash: "h".into(),
            grant_key: "k".into(),
            is_process,
        }
    }

    #[tokio::test]
    async fn a_merge_needs_the_confirmation_only_a_page_in_the_desktop_can_give() {
        let tab = Place::Conversation(Conversation {
            project_id: 1,
            feature_id: 2,
        });
        let cases = [
            (Some(principal(Place::Page, false)), None, false),
            (Some(principal(Place::Page, false)), Some("yes"), false),
            (Some(principal(Place::Page, false)), Some("merge"), true),
            (Some(principal(Place::Page, true)), Some("merge"), false),
            (Some(principal(tab, false)), Some("merge"), false),
            (Some(principal(tab, true)), Some("merge"), false),
            (None, Some("merge"), false),
        ];
        for (caller, header, passes) in cases {
            let mut request = Request::builder();
            if let Some(value) = header {
                request = request.header(CONFIRMED_HEADER, value);
            }
            let (mut parts, ()) = request.body(()).unwrap().into_parts();
            if let Some(caller) = caller {
                parts.extensions.insert(caller);
            }
            let confirmed = Confirmed::from_request_parts(&mut parts, &()).await;
            assert_eq!(confirmed.is_ok(), passes, "{header:?}");
            if let Err(error) = confirmed {
                assert_eq!(error.code(), "PULLS_CONFIRMATION_REQUIRED");
            }
        }
    }
}
