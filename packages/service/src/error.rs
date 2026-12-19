use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;

use crate::domain::telemetry::models::{
    DiagnosticCategory, DiagnosticFrame, DiagnosticReport, DiagnosticTag,
};
use crate::domain::telemetry::GitSubcommand;

mod database;
mod git;
mod origin;

pub use database::{DatabaseDetail, DatabaseFailure};
pub use git::{GitCommandErrorDetail, GitFailureKind, GitRejection};
pub use origin::{Detail, Origin};

#[derive(Debug, Serialize)]
pub struct ErrorResponse {
    pub error: String,
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

/// `Clone` so a [`crate::shared::singleflight::Singleflight`] can hand every
/// waiter the leader's error with its variant, code and origin intact.
#[derive(Debug, Clone)]
pub enum AppError {
    /// Unexpected database failure — a masked 500.
    DatabaseError(DatabaseDetail),
    /// 503 — SQLite busy/locked or the pool timed out; retryable. The driver
    /// detail is logged, never returned.
    DatabaseBusy(DatabaseDetail),
    /// 409 — a uniqueness or foreign-key constraint rejected the write. The
    /// driver detail (SQL names) is logged, never returned.
    ConstraintViolation(String),
    /// Git could not be run or produced unexpected output — a masked 500.
    GitCommandError(GitCommandErrorDetail),
    /// Git ran and refused the operation; its sanitized message is returned
    /// with a 4xx status and a stable `GIT_*` code.
    GitRejected(GitRejection),
    NotFound(String),
    BadRequest(String),
    Internal(Detail),
    Conflict(String),
    /// An endpoint-specific, stable public error code while preserving the
    /// repository-wide `{ error, code }` response envelope.
    Coded {
        status: StatusCode,
        code: &'static str,
        message: String,
    },
    /// Additional public data without changing an existing error's status, code or message.
    WithPublicDetails {
        error: Box<Self>,
        details: serde_json::Value,
    },
    /// 503 — a downstream resource is temporarily unhealthy. Used by the
    /// LSP host's crash-backoff to signal "retry later", matching the
    /// semantics web clients already understand.
    ServiceUnavailable(String),
    NeovimSpawnError {
        detail: String,
    },
    NeovimHandshakeTimeout,
    NeovimNotRunning {
        feature_id: String,
    },
    NeovimProcessNotRunning,
    NeovimFileNotFound {
        path: String,
    },
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            AppError::DatabaseError(msg) => write!(f, "Database error: {msg}"),
            AppError::DatabaseBusy(msg) => write!(f, "Database busy: {msg}"),
            AppError::ConstraintViolation(msg) => write!(f, "Constraint violation: {msg}"),
            // Same prefix for both git variants: streamed git operations
            // forward this Display text over WebSocket.
            AppError::GitCommandError(msg) => write!(f, "Git command error: {msg}"),
            AppError::GitRejected(rejection) => {
                write!(f, "Git command error: {}", rejection.message)
            }
            AppError::NotFound(msg) => write!(f, "Not found: {msg}"),
            AppError::BadRequest(msg) => write!(f, "Bad request: {msg}"),
            AppError::Internal(msg) => write!(f, "Internal error: {msg}"),
            AppError::Conflict(msg) => write!(f, "Conflict: {msg}"),
            AppError::Coded { message, .. } => f.write_str(message),
            AppError::WithPublicDetails { error, .. } => error.fmt(f),
            AppError::ServiceUnavailable(msg) => write!(f, "Service unavailable: {msg}"),
            AppError::NeovimSpawnError { detail } => write!(f, "Neovim spawn error: {detail}"),
            AppError::NeovimHandshakeTimeout => write!(f, "Neovim handshake timeout"),
            AppError::NeovimNotRunning { feature_id } => {
                write!(f, "Neovim not running for feature: {feature_id}")
            }
            AppError::NeovimProcessNotRunning => {
                write!(f, "Neovim process is not running")
            }
            AppError::NeovimFileNotFound { path } => {
                write!(f, "Neovim could not open file: {path}")
            }
        }
    }
}

impl std::error::Error for AppError {}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (error, details) = match self {
            Self::WithPublicDetails { error, details } => (*error, Some(details)),
            error => (error, None),
        };
        let (status, code) = error.status_and_code();
        error.report(status, code, crate::domain::telemetry::capture_diagnostic);
        let body = ErrorResponse {
            error: error.public_message(status),
            code: code.to_string(),
            details: details.filter(|_| status != StatusCode::INTERNAL_SERVER_ERROR),
        };
        (status, axum::Json(body)).into_response()
    }
}

impl From<sqlx::Error> for AppError {
    #[track_caller]
    fn from(err: sqlx::Error) -> Self {
        database::from_sqlx(err)
    }
}

/// The search for a CLI could not finish: a Cadencr failure (masked 500),
/// never "the CLI is not installed".
impl From<cli_discovery::DiscoveryError> for AppError {
    #[track_caller]
    fn from(error: cli_discovery::DiscoveryError) -> Self {
        AppError::internal(error.to_string())
    }
}

impl AppError {
    // Reported failures record their construction site; see `origin`.
    #[track_caller]
    pub fn internal(message: impl Into<String>) -> Self {
        Self::Internal(Detail::new(message))
    }

    #[track_caller]
    pub fn database(message: impl Into<String>) -> Self {
        Self::DatabaseError(DatabaseDetail::new(message))
    }

    #[track_caller]
    pub fn database_busy(message: impl Into<String>) -> Self {
        Self::DatabaseBusy(DatabaseDetail::new(message))
    }

    #[track_caller]
    pub fn git_command(message: impl Into<String>) -> Self {
        Self::GitCommandError(GitCommandErrorDetail::new(message))
    }

    /// [`AppError::git_command`] for the code at `origin`, which ran the git
    /// command `subcommand`.
    pub(crate) fn git_command_at(
        origin: Origin,
        subcommand: Option<GitSubcommand>,
        message: impl Into<String>,
    ) -> Self {
        Self::GitCommandError(GitCommandErrorDetail::at(origin, subcommand, message))
    }

    pub fn coded(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self::Coded {
            status,
            code,
            message: message.into(),
        }
    }

    pub(crate) fn code(&self) -> &'static str {
        self.status_and_code().1
    }

    pub(crate) fn coded_error_or(&self, fallback: &'static str) -> &'static str {
        match self {
            Self::Coded { code, .. } => code,
            Self::WithPublicDetails { error, .. } => error.coded_error_or(fallback),
            _ => fallback,
        }
    }

    /// The public details [`Self::with_public_details`] attached, if any.
    pub(crate) fn public_details(&self) -> Option<&serde_json::Value> {
        match self {
            Self::WithPublicDetails { details, .. } => Some(details),
            _ => None,
        }
    }

    pub(crate) fn with_public_details(self, details: serde_json::Value) -> Self {
        let error = match self {
            Self::WithPublicDetails { error, .. } => error,
            error => Box::new(error),
        };
        Self::WithPublicDetails { error, details }
    }

    /// Git exited non-zero: classify its (already sanitized) message.
    #[track_caller]
    pub fn git_rejected(message: impl Into<String>) -> Self {
        Self::GitRejected(GitRejection::classify(message))
    }

    /// [`AppError::git_rejected`] for the code at `origin`, which ran the git
    /// command `subcommand`.
    pub(crate) fn git_rejected_at(
        origin: Origin,
        subcommand: Option<GitSubcommand>,
        message: impl Into<String>,
    ) -> Self {
        Self::GitRejected(GitRejection::classify_at(origin, subcommand, message))
    }

    fn status_and_code(&self) -> (StatusCode, &'static str) {
        match self {
            AppError::DatabaseError(_) => (StatusCode::INTERNAL_SERVER_ERROR, "DATABASE_ERROR"),
            AppError::DatabaseBusy(_) => (StatusCode::SERVICE_UNAVAILABLE, "DATABASE_BUSY"),
            AppError::ConstraintViolation(_) => (StatusCode::CONFLICT, "CONSTRAINT_VIOLATION"),
            AppError::GitCommandError(_) => {
                (StatusCode::INTERNAL_SERVER_ERROR, "GIT_COMMAND_ERROR")
            }
            AppError::GitRejected(rejection) => (rejection.kind.status(), rejection.kind.code()),
            AppError::NotFound(_) => (StatusCode::NOT_FOUND, "NOT_FOUND"),
            AppError::BadRequest(_) => (StatusCode::BAD_REQUEST, "BAD_REQUEST"),
            AppError::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"),
            AppError::Conflict(_) => (StatusCode::CONFLICT, "CONFLICT"),
            AppError::Coded { status, code, .. } => (*status, *code),
            AppError::WithPublicDetails { error, .. } => error.status_and_code(),
            AppError::ServiceUnavailable(_) => {
                (StatusCode::SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE")
            }
            AppError::NeovimSpawnError { .. } => {
                (StatusCode::INTERNAL_SERVER_ERROR, "NEOVIM_SPAWN_ERROR")
            }
            AppError::NeovimHandshakeTimeout => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "NEOVIM_HANDSHAKE_TIMEOUT",
            ),
            AppError::NeovimNotRunning { .. } => (StatusCode::NOT_FOUND, "NEOVIM_NOT_RUNNING"),
            AppError::NeovimProcessNotRunning => {
                (StatusCode::NOT_FOUND, "NEOVIM_PROCESS_NOT_RUNNING")
            }
            AppError::NeovimFileNotFound { .. } => (StatusCode::NOT_FOUND, "NEOVIM_FILE_NOT_FOUND"),
        }
    }

    /// Server errors are logged and reported (to `capture`); client errors
    /// whose public message hides a detail (constraint text, git output) are
    /// still logged.
    fn report(
        &self,
        status: StatusCode,
        code: &'static str,
        capture: impl FnOnce(DiagnosticReport),
    ) {
        if status.is_server_error() {
            tracing::error!(code = code, error = %self, "request failed");
        } else if matches!(
            self,
            AppError::ConstraintViolation(_) | AppError::GitRejected(_)
        ) {
            tracing::warn!(code = code, error = %self, "request rejected");
        }
        if let Some(report) = self.diagnostic_report(status) {
            capture(report);
        }
    }

    /// What telemetry receives for this failure: its category, origin frame
    /// and curated tag. Nothing else.
    fn diagnostic_report(&self, status: StatusCode) -> Option<DiagnosticReport> {
        Some(DiagnosticReport {
            category: self.diagnostic_category(status)?,
            frames: self.origin_frames(),
            build_id: None,
            tag: self.diagnostic_tag(),
        })
    }

    /// Only curated application failures; never forward Display, trace fields
    /// or provider text. An unclassified git refusal is reported too: it may
    /// be plumbing that failed rather than git declining the user's request.
    fn diagnostic_category(&self, status: StatusCode) -> Option<DiagnosticCategory> {
        match self {
            AppError::GitRejected(rejection) => (rejection.kind == GitFailureKind::CommandFailed)
                .then_some(DiagnosticCategory::ServiceGit),
            _ if !status.is_server_error() => None,
            AppError::DatabaseError(_) => Some(DiagnosticCategory::ServiceDatabase),
            AppError::DatabaseBusy(_) => Some(DiagnosticCategory::ServiceDatabaseBusy),
            AppError::Internal(_) => Some(DiagnosticCategory::ServiceInternal),
            AppError::GitCommandError(_) => Some(DiagnosticCategory::ServiceGit),
            _ => None,
        }
    }

    /// The construction site of a failure that telemetry reports.
    fn origin(&self) -> Option<Origin> {
        match self {
            AppError::DatabaseError(detail) | AppError::DatabaseBusy(detail) => {
                Some(detail.origin())
            }
            AppError::Internal(detail) => Some(detail.origin()),
            AppError::GitCommandError(detail) => Some(detail.origin()),
            AppError::GitRejected(rejection) => Some(rejection.origin),
            _ => None,
        }
    }

    fn origin_frames(&self) -> Vec<DiagnosticFrame> {
        self.origin().and_then(Origin::frame).into_iter().collect()
    }

    /// The curated tag of a failure: the subcommand of the git command it
    /// came from, or the kind of database failure.
    fn diagnostic_tag(&self) -> Option<DiagnosticTag> {
        match self {
            AppError::DatabaseError(detail) | AppError::DatabaseBusy(detail) => {
                Some(DiagnosticTag::DatabaseFailure(detail.failure()))
            }
            AppError::GitCommandError(detail) => {
                detail.subcommand().map(DiagnosticTag::GitSubcommand)
            }
            AppError::GitRejected(rejection) => {
                rejection.subcommand.map(DiagnosticTag::GitSubcommand)
            }
            _ => None,
        }
    }

    /// The source file, line and curated tag value telemetry would receive
    /// for this failure, whether or not its kind is reported.
    #[cfg(test)]
    pub(crate) fn reported_site(&self) -> Option<(String, u32, Option<&'static str>)> {
        let [frame] = self.origin_frames().try_into().ok()?;
        let tag = self.diagnostic_tag().map(DiagnosticTag::value);
        Some((frame.filename, frame.lineno, tag))
    }

    fn public_message(&self, status: StatusCode) -> String {
        match self {
            AppError::DatabaseBusy(_) => database::BUSY_PUBLIC_MESSAGE.to_string(),
            AppError::ConstraintViolation(_) => database::CONSTRAINT_PUBLIC_MESSAGE.to_string(),
            AppError::GitRejected(rejection) => rejection.message.clone(),
            _ if status == StatusCode::INTERNAL_SERVER_ERROR => "Internal server error".to_string(),
            _ => self.to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use axum::response::IntoResponse;

    #[test]
    fn test_not_found_returns_404() {
        let err = AppError::NotFound("missing".into());
        let response = err.into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn test_bad_request_returns_400() {
        let err = AppError::BadRequest("invalid".into());
        let response = err.into_response();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn test_internal_returns_500() {
        let err = AppError::internal("boom");
        let response = err.into_response();
        assert_eq!(response.status(), StatusCode::INTERNAL_SERVER_ERROR);
    }

    #[test]
    fn neovim_file_not_found_maps_to_404_and_stable_code() {
        let response = AppError::NeovimFileNotFound {
            path: "/tmp/missing.rs".to_string(),
        }
        .into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn internal_error_body_does_not_expose_details() {
        let response = AppError::database("SELECT secret FROM private_table").into_response();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read response body");
        let body: serde_json::Value =
            serde_json::from_slice(&bytes).expect("decode error response");

        assert_eq!(body["error"], "Internal server error");
        assert_eq!(body["code"], "DATABASE_ERROR");
        assert!(!body["error"].as_str().unwrap().contains("SELECT"));
    }

    async fn response_parts(error: AppError) -> (StatusCode, serde_json::Value) {
        let response = error.into_response();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("read response body");
        let body = serde_json::from_slice(&bytes).expect("decode error response");
        (status, body)
    }

    #[tokio::test]
    async fn git_refusal_returns_its_message_with_a_stable_code() {
        let message = "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/a.rs\nPlease commit your changes or stash them before you switch branches.";
        let (status, body) = response_parts(AppError::git_rejected(message)).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(
            body,
            serde_json::json!({ "error": message, "code": "GIT_LOCAL_CHANGES_CONFLICT" })
        );
    }

    #[tokio::test]
    async fn unclassified_git_refusal_is_still_user_facing() {
        let message = "git status failed: fatal: index file corrupt";
        let (status, body) = response_parts(AppError::git_rejected(message)).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            body,
            serde_json::json!({ "error": message, "code": "GIT_COMMAND_FAILED" })
        );
    }

    #[tokio::test]
    async fn a_missing_or_unsafe_repository_has_its_own_code() {
        for (message, code) in [
            (
                "git status failed: fatal: not a git repository (or any of the parent directories): .git",
                "GIT_NOT_A_REPOSITORY",
            ),
            (
                "git status failed: fatal: detected dubious ownership in repository at '<path>'",
                "GIT_UNSAFE_REPOSITORY",
            ),
        ] {
            let (status, body) = response_parts(AppError::git_rejected(message)).await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
            assert_eq!(body, serde_json::json!({ "error": message, "code": code }));
        }
    }

    /// Only an unclassified refusal (and every server failure) reaches
    /// telemetry; a refusal git explained to the user does not.
    #[test]
    fn only_unclassified_git_refusals_and_git_breakage_are_reported() {
        let reported = |error: AppError| {
            let (status, _) = error.status_and_code();
            error
                .diagnostic_report(status)
                .map(|report| report.category)
        };
        for message in [
            "fatal: not a git repository (or any of the parent directories): .git",
            "fatal: detected dubious ownership in repository at '<path>'",
            "error: pathspec 'nope' did not match any file(s) known to git",
        ] {
            assert!(
                reported(AppError::git_rejected(message)).is_none(),
                "{message}"
            );
        }
        for error in [
            AppError::git_rejected("fatal: index file corrupt"),
            AppError::git_command("Failed to spawn git: ENOENT"),
        ] {
            assert!(matches!(
                reported(error),
                Some(DiagnosticCategory::ServiceGit)
            ));
        }
        assert!(matches!(
            reported(AppError::internal("boom")),
            Some(DiagnosticCategory::ServiceInternal)
        ));
        assert!(reported(AppError::NotFound("missing".into())).is_none());
    }

    /// The report sent for a git failure carries its origin frame and curated
    /// subcommand, and nothing else.
    #[test]
    fn a_git_failure_reports_its_origin_and_curated_subcommand() {
        let (origin, line) = (Origin::here(), line!());
        let args = ["--no-optional-locks", "status", "/Users/someone/repo"];
        let subcommand = Some(GitSubcommand::of(&args));
        let rejected = AppError::git_rejected_at(origin, subcommand, "fatal: index file corrupt");
        let broken = AppError::git_command_at(origin, subcommand, "Failed to spawn git");
        for error in [&rejected, &broken] {
            let (status, _) = error.status_and_code();
            let report = error.diagnostic_report(status).expect("reported");
            assert!(matches!(report.category, DiagnosticCategory::ServiceGit));
            assert_eq!(
                report.tag.map(|tag| (tag.name(), tag.value())),
                Some(("git_subcommand", "status"))
            );
            let [frame] = report.frames.try_into().expect("one source frame");
            assert_eq!(
                (frame.filename.as_str(), frame.lineno),
                ("src/error.rs", line)
            );
            assert!(report.build_id.is_none());
        }
        assert_eq!(
            format!("{broken:?}"),
            "GitCommandError(\"Failed to spawn git\")"
        );
        assert!(AppError::git_rejected("fatal: boom")
            .diagnostic_tag()
            .is_none());
        assert!(AppError::git_command("boom").diagnostic_tag().is_none());
    }

    /// The report reaches telemetry whole, curated subcommand included.
    #[test]
    fn report_hands_telemetry_the_whole_curated_report() {
        let subcommand = Some(GitSubcommand::of(&["status"]));
        let error =
            AppError::git_rejected_at(Origin::here(), subcommand, "fatal: index file corrupt");
        let (status, code) = error.status_and_code();
        let mut sent = None;
        error.report(status, code, |report| sent = Some(report));
        let sent = sent.expect("an unclassified refusal is reported");
        assert!(matches!(sent.category, DiagnosticCategory::ServiceGit));
        assert_eq!(sent.tag, subcommand.map(DiagnosticTag::GitSubcommand));
        assert_eq!(sent.frames.len(), 1);

        let refusal = AppError::git_rejected(
            "fatal: not a git repository (or any of the parent directories): .git",
        );
        let (status, code) = refusal.status_and_code();
        refusal.report(status, code, |_| {
            panic!("a classified refusal is not reported")
        });
    }

    /// A busy database reports under its own category; both database
    /// categories carry the curated failure kind, never the driver text.
    #[test]
    fn database_failures_report_their_category_and_curated_failure() {
        let secret = "SELECT secret FROM private_table WHERE path = '/Users/private'";
        let cases = [
            (
                AppError::from(sqlx::Error::PoolTimedOut),
                DiagnosticCategory::ServiceDatabaseBusy,
                "pool_timed_out",
            ),
            (
                AppError::from(sqlx::Error::RowNotFound),
                DiagnosticCategory::ServiceDatabase,
                "row_not_found",
            ),
            (
                AppError::from(sqlx::Error::Protocol(secret.into())),
                DiagnosticCategory::ServiceDatabase,
                "protocol",
            ),
            (
                AppError::database(secret),
                DiagnosticCategory::ServiceDatabase,
                "app",
            ),
            (
                AppError::database_busy(secret),
                DiagnosticCategory::ServiceDatabaseBusy,
                "app",
            ),
        ];
        for (error, category, failure) in cases {
            let (status, code) = error.status_and_code();
            let mut sent = None;
            error.report(status, code, |report| sent = Some(report));
            let sent = sent.unwrap_or_else(|| panic!("{error:?} is reported"));
            assert_eq!(sent.category, category, "{error:?}");
            assert_eq!(
                sent.tag.map(|tag| (tag.name(), tag.value())),
                Some(("database_failure", failure)),
                "{error:?}"
            );
            let [frame] = sent.frames.try_into().expect("one source frame");
            assert_eq!(frame.filename, "src/error.rs");
            assert!(sent.build_id.is_none());
        }
    }

    /// A constraint the user's write hit is theirs to resolve: not reported.
    #[tokio::test]
    async fn a_constraint_violation_is_not_reported() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE t (name TEXT UNIQUE)")
            .execute(&pool)
            .await
            .unwrap();
        let insert = "INSERT INTO t (name) VALUES ('dup')";
        sqlx::query(insert).execute(&pool).await.unwrap();
        let error = AppError::from(sqlx::query(insert).execute(&pool).await.unwrap_err());
        let (status, code) = error.status_and_code();
        error.report(status, code, |_| panic!("a conflict is not reported"));
        assert!(error.diagnostic_tag().is_none());
    }

    #[tokio::test]
    async fn git_spawn_failure_stays_masked() {
        let (status, body) =
            response_parts(AppError::git_command("Failed to spawn git: ENOENT")).await;
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            body,
            serde_json::json!({ "error": "Internal server error", "code": "GIT_COMMAND_ERROR" })
        );
    }

    #[test]
    fn git_rejection_keeps_the_streamed_display_prefix() {
        assert_eq!(
            AppError::git_rejected("fatal: boom").to_string(),
            "Git command error: fatal: boom"
        );
    }

    #[tokio::test]
    async fn constraint_violation_body_hides_the_sql_detail() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query("CREATE TABLE private_table (name TEXT UNIQUE)")
            .execute(&pool)
            .await
            .unwrap();
        let insert = "INSERT INTO private_table (name) VALUES ('dup')";
        sqlx::query(insert).execute(&pool).await.unwrap();
        let error = AppError::from(sqlx::query(insert).execute(&pool).await.unwrap_err());

        let (status, body) = response_parts(error).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(
            body,
            serde_json::json!({
                "error": "The change conflicts with existing data",
                "code": "CONSTRAINT_VIOLATION"
            })
        );
    }

    #[tokio::test]
    async fn database_busy_is_a_retryable_503() {
        let (status, body) = response_parts(AppError::from(sqlx::Error::PoolTimedOut)).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            body,
            serde_json::json!({
                "error": "The database is busy; please retry in a moment",
                "code": "DATABASE_BUSY"
            })
        );
    }

    fn origin_line(error: &AppError) -> (String, u32) {
        let (filename, lineno, _) = error.reported_site().expect("one source frame");
        (filename, lineno)
    }

    #[test]
    fn reported_failures_record_the_line_that_built_them() {
        let first = line!() + 2;
        let errors = [
            AppError::internal("boom"),
            AppError::database("boom"),
            AppError::database_busy("boom"),
            AppError::git_command("boom"),
            AppError::git_rejected("fatal: boom"),
        ];
        for (line, error) in (first..).zip(&errors) {
            assert_eq!(origin_line(error), ("src/error.rs".into(), line));
        }
        assert!(AppError::NotFound("missing".into())
            .origin_frames()
            .is_empty());
    }

    #[test]
    fn a_converted_database_error_records_the_question_mark() {
        fn query(error: sqlx::Error) -> Result<(), AppError> {
            Err(error)?;
            Ok(())
        }
        let line = line!() - 3;
        let error = query(sqlx::Error::RowNotFound).unwrap_err();
        assert!(matches!(error, AppError::DatabaseError(_)), "{error:?}");
        assert_eq!(origin_line(&error), ("src/error.rs".into(), line));
        let busy = query(sqlx::Error::PoolTimedOut).unwrap_err();
        assert!(matches!(busy, AppError::DatabaseBusy(_)), "{busy:?}");
        assert_eq!(origin_line(&busy), ("src/error.rs".into(), line));
    }

    #[tokio::test]
    async fn coded_error_preserves_the_public_code_and_message() {
        let response = AppError::coded(
            StatusCode::CONFLICT,
            "PROVIDER_ALREADY_INSTALLED",
            "provider is already installed",
        )
        .into_response();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["code"], "PROVIDER_ALREADY_INSTALLED");
        assert_eq!(body["error"], "provider is already installed");
    }
}
