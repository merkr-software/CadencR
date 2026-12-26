//! Calls this machine makes to a paired machine's API for an agent (hand a
//! conversation over, read one there), with the node token it holds for that
//! machine. A failure names the machine and keeps the peer's own error code.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use axum::http::StatusCode;
use serde::de::DeserializeOwned;
use serde::Serialize;

use super::client::{Failed, PeerError, PeerTarget};
use super::peers::{self, PeerRow};
use super::session_wire::SPAWN_PATH;
use super::session_wire::{PeerSpawnRequest, PeerSpawnResponse};
use super::{directory, pepper, sync};
use crate::domain::mesh::state::MeshState;
use crate::error::AppError;
use crate::shared::discard::cleanup;

/// Everything but unreserved URL characters is escaped.
const QUERY_VALUE: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

/// A peer's project lookup by origin identity
/// (`GET /api/projects/by-origin`, `projects.clone`).
pub fn by_origin_path(identity: &str) -> String {
    let identity = percent_encoding::utf8_percent_encode(identity, QUERY_VALUE);
    format!("/api/projects/by-origin?identity={identity}")
}

/// The other machine may fetch a branch and set up a worktree before it
/// answers a spawn.
const SPAWN_TIMEOUT: Duration = Duration::from_secs(120);
/// Asking what a spawn key made is a read there.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(30);

/// The machine refused with `code` as its own error code.
pub(crate) fn refused_with(error: &AppError, code: &str) -> bool {
    error.code() == "MESH_PEER_REFUSED"
        && error
            .public_details()
            .is_some_and(|details| details["code"].as_str() == Some(code))
}

/// A paired machine this machine can call.
pub struct PeerApi<'a> {
    state: &'a MeshState,
    peer: PeerRow,
    token: String,
    /// The address that last answered, tried first by the next call (a
    /// clone poll calls many times).
    working_url: Mutex<Option<String>>,
}

impl<'a> PeerApi<'a> {
    /// The machine `node_id`, with the token to call it. An unknown id lists
    /// the known machines; a machine this one holds no token for is refused.
    pub async fn connect(state: &'a MeshState, node_id: &str) -> Result<Self, AppError> {
        let Some(peer) = peers::get(&state.read_pool, node_id).await? else {
            let machines = directory::known_machines(&state.read_pool).await?;
            return Err(directory::unknown_machine(node_id, &machines));
        };
        let token = sync::outbound_token(&pepper(state)?, &peer)?.ok_or_else(|| {
            AppError::coded(
                StatusCode::CONFLICT,
                "MESH_PEER_NOT_LINKED",
                format!(
                    "This machine cannot call {} (`{}`) yet: the machines have not finished \
                     linking. Wait for the next mesh sync or pair them again.",
                    peer.name, peer.id
                ),
            )
        })?;
        Ok(Self {
            state,
            working_url: Mutex::new(peer.base_url.clone()),
            peer,
            token,
        })
    }

    pub fn id(&self) -> &str {
        &self.peer.id
    }

    pub fn name(&self) -> &str {
        &self.peer.name
    }

    pub async fn get<R: DeserializeOwned>(&self, path: &str) -> Result<R, AppError> {
        let (urls, fingerprint) = self.address();
        let target = self.target(&urls, &fingerprint);
        let result = self.state.node.net().http.get(&target, path).await;
        self.answer(result).await
    }

    /// [`Self::get`], `None` when the peer refuses with error `code`.
    pub async fn get_unless<R: DeserializeOwned>(
        &self,
        path: &str,
        code: &str,
    ) -> Result<Option<R>, AppError> {
        let (urls, fingerprint) = self.address();
        let target = self.target(&urls, &fingerprint);
        match self.state.node.net().http.get(&target, path).await {
            Err(PeerError::Rejected {
                code: Some(refused),
                ..
            }) if refused == code => Ok(None),
            result => self.answer(result).await.map(Some),
        }
    }

    /// A POST the peer must not receive twice (see
    /// [`super::client::PeerHttp::post_once`]). `timeout` replaces the
    /// default request timeout for a call the peer takes long to answer.
    pub async fn post<B: Serialize, R: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
        timeout: Option<Duration>,
    ) -> Result<R, AppError> {
        let (urls, fingerprint) = self.address();
        let target = self.target(&urls, &fingerprint);
        let http = &self.state.node.net().http;
        match http.post_once(&target, path, body, timeout).await {
            Ok(answer) => self.answer(Ok(answer)).await,
            Err(Failed {
                error: PeerError::Offline(detail),
                reached: true,
            }) => Err(outcome_unknown(&self.peer, &detail)),
            Err(failed) => self.answer(Err(failed.error)).await,
        }
    }

    /// Ask for a conversation there (`POST /api/mesh/sessions`).
    pub async fn spawn(&self, request: &PeerSpawnRequest) -> Result<PeerSpawnResponse, AppError> {
        self.post(SPAWN_PATH, request, Some(SPAWN_TIMEOUT)).await
    }

    /// What the request under `key` already made there
    /// ([`PeerSpawnRequest::lookup`]).
    pub async fn look_up_spawn(&self, key: &str) -> Result<PeerSpawnResponse, AppError> {
        let request = PeerSpawnRequest::lookup(key);
        self.post(SPAWN_PATH, &request, Some(LOOKUP_TIMEOUT)).await
    }

    fn address(&self) -> (Vec<String>, String) {
        let working = self
            .working_url
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        let mut urls = self.peer.candidate_urls();
        if let Some(position) = working.and_then(|url| urls.iter().position(|u| *u == url)) {
            let url = urls.remove(position);
            urls.insert(0, url);
        }
        (urls, self.peer.fingerprint.clone().unwrap_or_default())
    }

    fn target<'t>(&'t self, urls: &'t [String], fingerprint: &'t str) -> PeerTarget<'t> {
        PeerTarget {
            urls,
            fingerprint,
            token: Some(&self.token),
            system_trust: self.peer.endpoint_from_self,
        }
    }

    /// The answer, recording the call on the peer's row as sync does: the
    /// address that worked comes first next time, an unreachable machine
    /// shows its error. That record is bookkeeping: failing to write it must
    /// not turn a call the peer carried out into an error, nor replace the
    /// peer's own error.
    async fn answer<R>(&self, result: Result<(R, String), PeerError>) -> Result<R, AppError> {
        let pool = &self.state.write_pool;
        match result {
            Ok((answer, url)) => {
                cleanup(
                    peers::record_call(pool, &self.peer.id, Ok(&url)).await,
                    "record the peer address that answered",
                );
                *self
                    .working_url
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner) = Some(url);
                Ok(answer)
            }
            Err(error) => {
                if let PeerError::Offline(_) = error {
                    cleanup(
                        peers::record_call(pool, &self.peer.id, Err(&error.to_string())).await,
                        "record the peer as unreachable",
                    );
                }
                Err(peer_error(&self.peer, error))
            }
        }
    }
}

/// A call that must not run twice left, then got no answer: it may have
/// been carried out there.
fn outcome_unknown(peer: &PeerRow, detail: &str) -> AppError {
    AppError::coded(
        StatusCode::GATEWAY_TIMEOUT,
        "MESH_PEER_OUTCOME_UNKNOWN",
        format!(
            "Machine {} (`{}`) did not answer ({detail}), but the request may have reached it \
             and taken effect there. Do not repeat it: ask the user to check that machine first.",
            peer.name, peer.id
        ),
    )
    .with_public_details(serde_json::json!({ "node_id": peer.id }))
}

/// A failed peer call as the agent reads it: which machine, and the peer's
/// own status and code when it answered.
fn peer_error(peer: &PeerRow, error: PeerError) -> AppError {
    let machine = format!("{} (`{}`)", peer.name, peer.id);
    match error {
        PeerError::Offline(detail) => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PEER_UNREACHABLE",
            format!("Machine {machine} is unreachable: {detail}"),
        ),
        PeerError::Rejected {
            status,
            code,
            message,
        } => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PEER_REFUSED",
            format!(
                "Machine {machine} refused ({status} {}): {message}",
                code.as_deref().unwrap_or("no code")
            ),
        )
        .with_public_details(serde_json::json!({
            "node_id": peer.id,
            "status": status,
            "code": code,
        })),
        PeerError::Invalid(detail) => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PEER_INVALID_ANSWER",
            format!("Machine {machine} answered something this machine cannot read: {detail}"),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn peer() -> PeerRow {
        PeerRow {
            id: "b".into(),
            name: "Laptop".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            cadencr_version: "1".into(),
            headless: false,
            capabilities: None,
            urls: vec![],
            base_url: None,
            fingerprint: None,
            endpoint_from_self: false,
            outbound_token: None,
            advert_version: None,
            last_seen_at: None,
            last_error: None,
            identity_key: None,
        }
    }

    #[test]
    fn the_identity_is_sent_as_a_query_value() {
        assert_eq!(
            by_origin_path("github.com/acme/app"),
            "/api/projects/by-origin?identity=github.com%2Facme%2Fapp"
        );
        assert_eq!(
            by_origin_path("[::1]:2222/o/r"),
            "/api/projects/by-origin?identity=%5B%3A%3A1%5D%3A2222%2Fo%2Fr"
        );
    }

    #[test]
    fn a_refusal_keeps_the_peer_code_and_names_the_machine() {
        let error = peer_error(
            &peer(),
            PeerError::Rejected {
                status: 403,
                code: Some("CLONE_LOCAL_SOURCE_FORBIDDEN".into()),
                message: "local sources are refused".into(),
            },
        );
        assert_eq!(error.code(), "MESH_PEER_REFUSED");
        let text = error.to_string();
        assert!(text.contains("Laptop (`b`)"), "{text}");
        assert!(text.contains("403 CLONE_LOCAL_SOURCE_FORBIDDEN"), "{text}");
        let offline = peer_error(&peer(), PeerError::Offline("timed out".into()));
        assert_eq!(offline.code(), "MESH_PEER_UNREACHABLE");
        // A spawn that left and got no answer is not "unreachable".
        let unknown = outcome_unknown(&peer(), "timed out");
        assert_eq!(unknown.code(), "MESH_PEER_OUTCOME_UNKNOWN");
        assert!(unknown.to_string().contains("Do not repeat it"));
    }
}
