use crate::error::AppError;
use cadencr_registry_publisher::author_release::Error;
pub(crate) use cadencr_registry_publisher::author_release::{
    ArchiveFile, GitHubArchive, GitHubPublishRequest, GitHubPublishedRelease,
    GitHubReleaseExpectation, GitHubReleaseInspection,
};

/// A publication failure as the service's error, with the caller as its origin.
#[track_caller]
pub(crate) fn app_error(error: Error) -> AppError {
    match error {
        Error::BadRequest(message) => AppError::BadRequest(message),
        Error::Internal(message) => AppError::internal(message),
        Error::Coded {
            status,
            code,
            message,
        } => AppError::coded(status, code, message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::response::IntoResponse as _;

    #[test]
    fn shared_errors_preserve_service_display_status_and_codes() {
        let invalid = app_error(Error::BadRequest("invalid source".into()));
        assert_eq!(invalid.to_string(), "Bad request: invalid source");
        assert_eq!(invalid.into_response().status(), StatusCode::BAD_REQUEST);
        let internal = app_error(Error::Internal("read failed".into()));
        assert_eq!(internal.to_string(), "Internal error: read failed");
        assert_eq!(
            internal.into_response().status(),
            StatusCode::INTERNAL_SERVER_ERROR
        );
        let coded = app_error(Error::Coded {
            status: StatusCode::CONFLICT,
            code: "PUBLICATION_RELEASE_CONFLICT",
            message: "binding changed".into(),
        });
        assert!(matches!(coded, AppError::Coded {
            status: StatusCode::CONFLICT, code: "PUBLICATION_RELEASE_CONFLICT", ref message,
        } if message == "binding changed"));
        assert_eq!(coded.to_string(), "binding changed");
        assert_eq!(coded.into_response().status(), StatusCode::CONFLICT);
    }
}
