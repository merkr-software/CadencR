//! What a page's routes on issues and pull requests share: the connected forge
//! of a project, how a request names it, and the error codes. Each error has
//! the same meaning for both, under `ISSUES_` or `PULLS_`.

use axum::http::StatusCode;
use serde::Deserialize;
use utoipa::{IntoParams, ToSchema};

use crate::domain::git::forge::issues::{self, IssuesError};
use crate::domain::git::forge::ForgeContext;
use crate::domain::plugins::state::PluginsState;
use crate::domain::projects;
use crate::error::AppError;

/// Which repository a request is about.
#[derive(Debug, Clone, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct RepositoryQuery {
    /// The project whose repository it is.
    pub project_id: i64,
    /// The `web_url` of the repository the page means, as the projects list
    /// gave it: 409 `…_REPOSITORY_CHANGED` when the project's is another.
    pub repository: Option<String>,
}

#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct ImageQuery {
    /// The project whose repository it is.
    pub project_id: i64,
    /// As in the list.
    pub repository: Option<String>,
    /// The image's address, as the Markdown writes it.
    pub url: String,
}

impl ImageQuery {
    pub fn repository(&self) -> RepositoryQuery {
        RepositoryQuery {
            project_id: self.project_id,
            repository: self.repository.clone(),
        }
    }
}

/// The bytes of an image.
#[derive(ToSchema)]
#[schema(value_type = String, format = Binary)]
pub struct PluginForgeImage(#[allow(dead_code)] Vec<u8>);

#[derive(Debug, Deserialize, ToSchema)]
pub struct PluginCommentText {
    /// In the forge's Markdown.
    pub body: String,
}

/// Which family of codes an error answers with.
#[derive(Clone, Copy)]
pub enum Subject {
    Issues,
    Pulls,
}

/// The connected forge of a project's `origin` remote, as its folder names it now.
pub async fn project_forge(
    state: &PluginsState,
    query: &RepositoryQuery,
    subject: Subject,
) -> Result<ForgeContext, AppError> {
    let project = projects::repository::get_project(&state.read_pool, query.project_id).await?;
    // Stored when it changed, so the project list says the same.
    let origin = projects::origin::origin_now(&state.write_pool, &project).await?;
    let url = origin.as_ref().map(|origin| origin.url.as_str());
    issues::for_repository(&state.git, url, query.repository.as_deref())
        .await
        .map_err(|error| subject.coded(error))
}

impl Subject {
    pub fn coded(self, error: IssuesError) -> AppError {
        let message = error.to_string();
        let (status, issues, pulls) = match error {
            IssuesError::Host(error) => return error,
            IssuesError::NoRepository => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "ISSUES_NO_REPOSITORY",
                "PULLS_NO_REPOSITORY",
            ),
            IssuesError::UnsupportedHost(_) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "ISSUES_UNSUPPORTED_HOST",
                "PULLS_UNSUPPORTED_HOST",
            ),
            IssuesError::NotConnected(_) => (
                StatusCode::CONFLICT,
                "ISSUES_NOT_CONNECTED",
                "PULLS_NOT_CONNECTED",
            ),
            IssuesError::Rejected(_) => (
                StatusCode::CONFLICT,
                "ISSUES_AUTH_REJECTED",
                "PULLS_AUTH_REJECTED",
            ),
            IssuesError::NotFound => (StatusCode::NOT_FOUND, "ISSUES_NOT_FOUND", "PULLS_NOT_FOUND"),
            IssuesError::ImageNotFound => (
                StatusCode::NOT_FOUND,
                "ISSUES_IMAGE_NOT_FOUND",
                "PULLS_IMAGE_NOT_FOUND",
            ),
            IssuesError::RepositoryChanged(_) => (
                StatusCode::CONFLICT,
                "ISSUES_REPOSITORY_CHANGED",
                "PULLS_REPOSITORY_CHANGED",
            ),
            IssuesError::HeadChanged => (
                StatusCode::CONFLICT,
                "ISSUES_HEAD_CHANGED",
                "PULLS_HEAD_CHANGED",
            ),
            IssuesError::BadCursor => (
                StatusCode::BAD_REQUEST,
                "ISSUES_CURSOR_INVALID",
                "PULLS_CURSOR_INVALID",
            ),
            IssuesError::Invalid(_) => (StatusCode::BAD_REQUEST, "ISSUES_INVALID", "PULLS_INVALID"),
            IssuesError::Refused(_) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "ISSUES_REFUSED",
                "PULLS_REFUSED",
            ),
            IssuesError::RateLimited(_) => (
                StatusCode::TOO_MANY_REQUESTS,
                "ISSUES_RATE_LIMITED",
                "PULLS_RATE_LIMITED",
            ),
            IssuesError::Unavailable(_) => (
                StatusCode::BAD_GATEWAY,
                "ISSUES_UNAVAILABLE",
                "PULLS_UNAVAILABLE",
            ),
        };
        let code = match self {
            Subject::Issues => issues,
            Subject::Pulls => pulls,
        };
        AppError::coded(status, code, message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_error_means_the_same_for_issues_and_pull_requests() {
        for (error, suffix) in [
            (IssuesError::NotFound, "NOT_FOUND"),
            (IssuesError::Refused("no".into()), "REFUSED"),
            (IssuesError::Rejected("no".into()), "AUTH_REJECTED"),
            (IssuesError::RateLimited("wait".into()), "RATE_LIMITED"),
        ] {
            let text = error.to_string();
            let coded = Subject::Pulls.coded(error);
            assert_eq!(coded.code(), format!("PULLS_{suffix}"));
            assert!(coded.to_string().contains(&text));
        }
        let coded = Subject::Issues.coded(IssuesError::NotFound);
        assert_eq!(coded.code(), "ISSUES_NOT_FOUND");
    }
}
