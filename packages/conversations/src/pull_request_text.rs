//! The title and description of a pull request, drafted by the model that
//! names conversations.
//!
//! A suggestion for a form the user corrects and sends: nothing here talks to
//! a forge. The git domain chooses what of the changes may be shown
//! ([`cadencr_git::forge::creation::change_digest`]).

use std::time::Duration;

use axum::extract::{Json, Path, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::Router;
use serde::{Deserialize, Serialize};
use tracing::warn;
use utoipa::ToSchema;

use crate::error::AppError;
use crate::state::ConversationsContext;
use crate::ws_session::auto_name::{ask_naming_model, NamingRequest};
use cadencr_git::forge::creation::change_digest;
use cadencr_projects::features::service::get_feature_cwd;

mod prompt;

/// Several times what a small model takes on the largest digest.
const DRAFT_DEADLINE: Duration = Duration::from_secs(60);

#[derive(Debug, Deserialize, ToSchema)]
pub struct PullRequestTextRequest {
    /// The branch the changes are compared with.
    pub target_branch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PullRequestText {
    pub title: String,
    pub body: String,
}

#[utoipa::path(post, path = "/api/features/{id}/pull-request-text",
    params(("id" = i64, Path,)),
    request_body = PullRequestTextRequest,
    responses((status = 200, body = PullRequestText)))]
pub async fn draft_pull_request_text_handler(
    State(state): State<ConversationsContext>,
    Path(feature_id): Path<i64>,
    Json(body): Json<PullRequestTextRequest>,
) -> Result<Json<PullRequestText>, AppError> {
    let git = &state.projects.git;
    let digest = change_digest(git, feature_id, &body.target_branch).await?;
    if digest.commits.is_empty() && digest.files.is_empty() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "PR_TEXT_NOTHING_TO_DESCRIBE",
            "This branch has no change its target does not have.",
        ));
    }
    let cwd = get_feature_cwd(&state.read_pool, feature_id).await?;
    let request = || {
        Ok(NamingRequest {
            system_prompt: prompt::SYSTEM_PROMPT.to_string(),
            prompt: prompt::build(&digest),
            deadline: DRAFT_DEADLINE,
        })
    };
    ask_naming_model(&state.read_pool, feature_id, &cwd, request, prompt::read)
        .await
        .map(Json)
        .map_err(|error| draft_failure(feature_id, &error))
}

pub fn pull_request_text_router() -> Router<ConversationsContext> {
    Router::new().route(
        "/api/features/{id}/pull-request-text",
        post(draft_pull_request_text_handler),
    )
}

/// The naming model's failures speak of naming a conversation. What matters
/// here is whether trying again can help.
fn draft_failure(feature_id: i64, error: &AppError) -> AppError {
    warn!(
        feature_id,
        code = error.code(),
        "pull request text: draft failed"
    );
    match error.code() {
        "AUTO_NAME_TIMEOUT" | "AUTO_NAME_START_TIMEOUT" => AppError::coded(
            StatusCode::GATEWAY_TIMEOUT,
            "PR_TEXT_TIMEOUT",
            "The model did not answer in time.",
        ),
        "PR_TEXT_EMPTY" => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "PR_TEXT_EMPTY",
            "The model's answer could not be used.",
        ),
        _ => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "PR_TEXT_UNAVAILABLE",
            "The model that names your conversations could not draft this text. Check it in workspace settings.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_says_what_the_problem_was() {
        let failed = |code| {
            draft_failure(1, &AppError::coded(StatusCode::BAD_GATEWAY, code, "x"))
                .code()
                .to_string()
        };
        assert_eq!(failed("AUTO_NAME_TIMEOUT"), "PR_TEXT_TIMEOUT");
        assert_eq!(failed("PR_TEXT_EMPTY"), "PR_TEXT_EMPTY");
        assert_eq!(failed("AUTO_NAME_CLI_NOT_FOUND"), "PR_TEXT_UNAVAILABLE");
        assert_eq!(failed("NO_MODEL_AVAILABLE"), "PR_TEXT_UNAVAILABLE");
    }
}
