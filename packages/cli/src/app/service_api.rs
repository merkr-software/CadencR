//! Calls to the loopback API of a service this CLI started (`cadencr serve`).

use std::path::PathBuf;
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::{operation_error, Diagnostic};

const TOKEN_HEADER: &str = "x-cadencr-token";

pub(super) struct ServiceApi {
    client: reqwest::Client,
    base_url: String,
    token: String,
}

#[derive(Deserialize)]
pub(super) struct Project {
    pub(super) id: i64,
    pub(super) name: String,
    pub(super) path: PathBuf,
}

#[derive(Serialize)]
struct CreateProject<'a> {
    name: &'a str,
    path: &'a std::path::Path,
}

#[derive(Deserialize)]
pub(super) struct RemoteStatus {
    pub(super) port: Option<u16>,
}

#[derive(Deserialize, Serialize)]
pub(super) struct PairingCode {
    pub(super) urls: Vec<String>,
    pub(super) fingerprint: String,
    pub(super) expires_in_secs: u64,
}

/// A one-time code pairing another machine with this one
/// (`POST /api/mesh/pairing-code`).
#[derive(Deserialize, Serialize)]
pub(super) struct MachinePairingCode {
    pub(super) code: String,
    pub(super) expires_in_secs: u64,
    pub(super) name: String,
    pub(super) fingerprint: String,
}

/// A machine of the mesh (`POST /api/mesh/pair` answers the paired one).
#[derive(Deserialize, Serialize)]
pub(super) struct MeshMachine {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) online: bool,
}

/// This machine's identity in the CadencR mesh (`GET /api/mesh/self`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
pub(super) struct MachineNode {
    pub(super) id: String,
    pub(super) name: String,
}

/// The service gives a join 45 s end to end (`mesh::pairing::PAIR_DEADLINE`),
/// every address of the code included: wait longer, so the CLI reports its
/// outcome rather than its own timeout.
const JOIN_TIMEOUT: Duration = Duration::from_secs(60);

/// The service's error body (`AppError`).
#[derive(Deserialize)]
struct ServiceError {
    error: String,
    code: Option<String>,
}

impl ServiceApi {
    pub(super) fn new(base_url: String, token: String) -> Result<Self, Diagnostic> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .no_proxy()
            .build()
            .map_err(|error| operation_error("CLI_SERVICE_UNREACHABLE", error))?;
        Ok(Self {
            client,
            base_url,
            token,
        })
    }

    /// Whether the service answers its authenticated health check yet.
    pub(super) async fn healthy(&self) -> bool {
        let response = self
            .client
            .get(self.url("/api/health"))
            .header(TOKEN_HEADER, &self.token)
            .timeout(Duration::from_secs(2))
            .send()
            .await;
        response.is_ok_and(|response| response.status().is_success())
    }

    pub(super) async fn projects(&self) -> Result<Vec<Project>, Diagnostic> {
        self.call(self.client.get(self.url("/api/projects"))).await
    }

    pub(super) async fn create_project(
        &self,
        name: &str,
        path: &std::path::Path,
    ) -> Result<Project, Diagnostic> {
        let request = self
            .client
            .post(self.url("/api/projects"))
            .json(&CreateProject { name, path });
        self.call(request).await
    }

    pub(super) async fn enable_remote(&self) -> Result<RemoteStatus, Diagnostic> {
        self.call(self.client.post(self.url("/api/remote/enable")))
            .await
    }

    /// Stops remote access and saves it off, the inverse of `enable_remote`.
    pub(super) async fn disable_remote(&self) -> Result<(), Diagnostic> {
        self.call::<serde_json::Value>(self.client.post(self.url("/api/remote/disable")))
            .await
            .map(drop)
    }

    pub(super) async fn pairing_code(&self) -> Result<PairingCode, Diagnostic> {
        self.call(self.client.post(self.url("/api/remote/pairing-code")))
            .await
    }

    pub(super) async fn machine_pairing_code(&self) -> Result<MachinePairingCode, Diagnostic> {
        self.call(self.client.post(self.url("/api/mesh/pairing-code")))
            .await
    }

    pub(super) async fn join_machine(&self, code: &str) -> Result<MeshMachine, Diagnostic> {
        let request = self
            .client
            .post(self.url("/api/mesh/pair"))
            .timeout(JOIN_TIMEOUT)
            .json(&serde_json::json!({ "code": code }));
        self.call(request).await
    }

    /// This machine's identity; `None` from a service too old to have one.
    pub(super) async fn machine(&self) -> Result<Option<MachineNode>, Diagnostic> {
        let (status, body) = self
            .fetch(self.client.get(self.url("/api/mesh/self")))
            .await?;
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        parse(status, &body).map(Some)
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    async fn call<T: DeserializeOwned>(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<T, Diagnostic> {
        let (status, body) = self.fetch(request).await?;
        parse(status, &body)
    }

    async fn fetch(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<(reqwest::StatusCode, Vec<u8>), Diagnostic> {
        let response = request
            .header(TOKEN_HEADER, &self.token)
            .send()
            .await
            .map_err(|error| operation_error("CLI_SERVICE_UNREACHABLE", error))?;
        let status = response.status();
        let body = response
            .bytes()
            .await
            .map_err(|error| operation_error("CLI_SERVICE_UNREACHABLE", error))?;
        Ok((status, body.to_vec()))
    }
}

fn parse<T: DeserializeOwned>(status: reqwest::StatusCode, body: &[u8]) -> Result<T, Diagnostic> {
    if !status.is_success() {
        return Err(service_error(status, body));
    }
    serde_json::from_slice(body)
        .map_err(|error| operation_error("CLI_SERVICE_RESPONSE_INVALID", error))
}

fn service_error(status: reqwest::StatusCode, body: &[u8]) -> Diagnostic {
    let message = match serde_json::from_slice::<ServiceError>(body) {
        Ok(ServiceError {
            error,
            code: Some(code),
        }) => format!("{error} ({code})"),
        Ok(ServiceError { error, code: None }) => error,
        Err(_) => format!("the service answered {status}"),
    };
    operation_error("CLI_SERVICE_REQUEST_FAILED", message)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The service ends a join within 45 s (`PAIR_DEADLINE`); the CLI waits
    /// longer, so a slow join reports its outcome, not the CLI's timeout.
    #[test]
    fn a_join_outlasts_the_service_pairing_deadline() {
        assert!(JOIN_TIMEOUT >= Duration::from_secs(45 + 10));
    }

    #[test]
    fn service_errors_keep_the_message_and_code() {
        let error = service_error(
            reqwest::StatusCode::CONFLICT,
            br#"{"error":"Enable remote access before pairing","code":"CONFLICT"}"#,
        );
        assert_eq!(error.code, "CLI_SERVICE_REQUEST_FAILED");
        assert_eq!(
            error.message,
            "Enable remote access before pairing (CONFLICT)"
        );
        let opaque = service_error(reqwest::StatusCode::BAD_GATEWAY, b"<html>");
        assert_eq!(opaque.message, "the service answered 502 Bad Gateway");
    }
}
