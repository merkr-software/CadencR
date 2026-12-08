use std::time::Duration;

use super::{ensure_success, OpenCodeClient};
use crate::error::SdkError;

/// Deleting a session is a local database write: a server that does not
/// answer fails the call instead of holding the caller. (The host bounds the
/// whole discard a little longer, so this error is the one it reports.)
const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);

impl OpenCodeClient {
    /// `DELETE /session/{id}` — remove the session and its history, scoped to
    /// the session's `directory` (an `opencode acp` server otherwise answers
    /// from its own working directory's project).
    pub async fn delete_session(
        &self,
        session_id: &str,
        directory: Option<&str>,
    ) -> Result<(), SdkError> {
        let request = self
            .http
            .delete(format!("{}/session/{session_id}", self.base_url))
            .timeout(REQUEST_TIMEOUT);
        let response = self.maybe_scoped_request(request, directory).send().await?;
        ensure_success(response).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use axum::extract::{Path, RawQuery, State};
    use axum::http::HeaderMap;
    use axum::routing::delete;
    use axum::{Json, Router};
    use serde_json::json;
    use tokio::net::TcpListener;

    use super::OpenCodeClient;
    use crate::error::SdkError;

    async fn serve(app: Router) -> OpenCodeClient {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client =
            OpenCodeClient::with_base_url(format!("http://{}", listener.local_addr().unwrap()));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        client
    }

    #[tokio::test]
    async fn deletes_the_session_by_id_in_its_directory() {
        let deleted = Arc::new(Mutex::new(Vec::new()));
        let client = serve(
            Router::new()
                .route(
                    "/session/{id}",
                    delete(
                        |State(deleted): State<Arc<Mutex<Vec<String>>>>,
                         Path(id): Path<String>,
                         headers: HeaderMap,
                         RawQuery(query): RawQuery| async move {
                            let header = headers
                                .get("x-opencode-directory")
                                .and_then(|value| value.to_str().ok())
                                .unwrap_or_default()
                                .to_string();
                            deleted.lock().unwrap().push(format!(
                                "{id} ?{} header={header}",
                                query.unwrap_or_default()
                            ));
                            Json(json!(true))
                        },
                    ),
                )
                .with_state(Arc::clone(&deleted)),
        )
        .await;

        client
            .delete_session("ses_1", Some("/tmp/project"))
            .await
            .unwrap();

        assert_eq!(
            *deleted.lock().unwrap(),
            vec!["ses_1 ?directory=%2Ftmp%2Fproject header=/tmp/project".to_string()]
        );
    }

    #[tokio::test]
    async fn surfaces_a_session_opencode_does_not_know() {
        let client = serve(Router::new()).await;

        let error = client.delete_session("ses_gone", None).await.unwrap_err();

        assert!(
            matches!(error, SdkError::HttpStatus { status: 404, .. }),
            "{error:?}"
        );
    }
}
