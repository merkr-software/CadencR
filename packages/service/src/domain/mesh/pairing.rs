//! Pairing two machines with a one-time code.
//!
//! B (the code's machine) must run its remote listener; A (the joining
//! machine) need not: A calls B, pinning the fingerprint the code carries,
//! hands B a node token to call A, and gets one to call B. Both then hold the
//! other in `mesh_nodes`; the first sync follows at once.

use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;

use super::address::AddressPolicy;
use super::client::{PeerError, PeerTarget};
use super::code::MachineCode;
use super::scopes::MACHINE_SCOPES;
use super::sync::store_outbound_token;
use super::view::{self, MeshNode};
use super::wire::{PairAcceptRequest, PairAcceptResponse, RevocationKind};
use super::{identity_keys, node_tokens, peers, pepper, revocations, MeshPools};
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// The whole join, every address of the code included: one deadline, so the
/// caller (the desktop, `cadencr pair --join` with a longer budget) always
/// gets the outcome. A join cut short keeps its token, as any unanswered one.
pub const PAIR_DEADLINE: std::time::Duration = std::time::Duration::from_secs(45);

/// `POST /api/mesh/pairing-code`.
#[derive(Debug, Serialize, ToSchema)]
pub struct MachinePairingCode {
    /// Paste it on the other machine (`POST /api/mesh/pair`).
    pub code: String,
    pub expires_in_secs: u64,
    pub node_id: String,
    pub name: String,
    pub urls: Vec<String>,
    pub fingerprint: String,
}

/// `POST /api/mesh/pair`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct PairMachineRequest {
    pub code: String,
}

/// Mint a machine pairing code for this machine (replacing a previous one).
pub async fn mint_code(state: &AppState) -> Result<MachinePairingCode, AppError> {
    if state.remote.status().await.is_none() {
        return Err(AppError::coded(
            StatusCode::CONFLICT,
            "MESH_PAIRING_REMOTE_DISABLED",
            "Turn remote access on: the other machine connects to this one",
        ));
    }
    let me = view::self_advert(state).await?;
    let fingerprint = me.fingerprint.clone().unwrap_or_default();
    let minted = state.mesh.net().machine_codes.mint();
    let code = MachineCode::new(&me, minted.code);
    Ok(MachinePairingCode {
        code: code.encode(),
        expires_in_secs: minted.expires_in_secs,
        node_id: me.id,
        name: me.name,
        urls: me.urls,
        fingerprint,
    })
}

/// A: join the machine whose code the user pasted. Returns that machine.
pub async fn join(state: &AppState, code: &str) -> Result<MeshNode, AppError> {
    let mut code = MachineCode::decode(code)?;
    code.urls = callable_urls(state.mesh.net().http.policy(), &code.urls)?;
    let pools = MeshPools::from(state);
    let self_id = state.mesh.self_id(&pools).await?;
    if code.node_id == self_id {
        return Err(pair_self());
    }
    // Refused before anything is sent: B would link this machine, and this
    // one would then refuse B.
    admit_key(state, &code.node_id, code.key.as_deref()).await?;
    let pepper = pepper(state)?;
    // Nothing is retired before the peer confirms: if the answer is lost
    // after the peer linked this machine, the token it used still works.
    let token_for_peer =
        node_tokens::mint_pending(&pools.write, &pepper, &code.node_id, &MACHINE_SCOPES).await?;
    let request = PairAcceptRequest {
        secret: code.secret.clone(),
        node: view::self_advert(state).await?,
        token: token_for_peer.clone(),
    };
    let target = PeerTarget {
        urls: &code.urls,
        fingerprint: &code.fingerprint,
        token: None,
        // The code came from the user's own hands: its names may be tunnels.
        system_trust: true,
    };
    let answer = ask_accept(&state.mesh.net().http, &target, &request, PAIR_DEADLINE).await;
    // A refusal withdraws the token minted for the peer; with no answer the
    // peer may have linked this machine anyway, so the token stays.
    let (failure, withdraw) = match answer {
        Ok((answer, used)) if answer.node.id == code.node_id && same_key(&code, &answer.node) => {
            link(state, &self_id, &answer.node, &answer.token).await?;
            node_tokens::trim(&pools.write, &code.node_id).await?;
            peers::record_call(&pools.write, &code.node_id, Ok(&used)).await?;
            remote_repo::record_audit(&pools.write, "mesh_pair", None, Some(&code.node_id)).await?;
            state.mesh.net().wake_sync();
            return paired_node(state, &code.node_id).await;
        }
        Ok(_) => (
            AppError::coded(
                StatusCode::BAD_GATEWAY,
                "MESH_PAIR_IDENTITY_MISMATCH",
                "The machine that answered is not the one in the code (machine id or key)",
            ),
            true,
        ),
        Err(error) => {
            let withdraw = matches!(error, PeerError::Rejected { .. });
            (join_error(&code, error), withdraw)
        }
    };
    if withdraw {
        node_tokens::revoke_raw(&pools.write, &pepper, &token_for_peer).await?;
    }
    let detail = format!("{}: {failure}", code.node_id);
    remote_repo::record_audit(&pools.write, "mesh_pair_failed", None, Some(&detail)).await?;
    Err(failure)
}

/// `pair/accept` at the code's addresses, all of them within `deadline`.
async fn ask_accept(
    http: &super::client::PeerHttp,
    target: &PeerTarget<'_>,
    request: &PairAcceptRequest,
    deadline: std::time::Duration,
) -> Result<(PairAcceptResponse, String), PeerError> {
    let call = http.post::<_, PairAcceptResponse>(target, "/api/mesh/pair/accept", request);
    tokio::time::timeout(deadline, call)
        .await
        .unwrap_or_else(|_| {
            Err(PeerError::Offline(format!(
                "no answer within {} s",
                deadline.as_secs_f32()
            )))
        })
}

async fn paired_node(state: &AppState, node_id: &str) -> Result<MeshNode, AppError> {
    view::nodes(state)
        .await?
        .into_iter()
        .find(|node| node.id == node_id)
        .ok_or_else(|| AppError::internal("the paired machine is missing from the list"))
}

/// The answer comes from the code's machine key, when the code names one.
fn same_key(code: &MachineCode, answer: &super::wire::NodeAdvert) -> bool {
    code.key.is_none() || code.key == answer.key
}

/// A pairing binds `key` to `node_id` unless this machine holds another key
/// for it while it is paired: only unpairing it first lets a new key in.
async fn admit_key(state: &AppState, node_id: &str, key: Option<&str>) -> Result<(), AppError> {
    if revocations::is_revoked(&state.read_pool, RevocationKind::Node, node_id).await? {
        return Ok(());
    }
    identity_keys::check(state, node_id, key, "pairing").await
}

fn pair_self() -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "MESH_PAIR_SELF",
        "This code belongs to this machine: paste it on the other one",
    )
}

/// The code's addresses this machine may call. An older machine also lists
/// its link-local ones: those are left out, and only a code with no address
/// left is refused.
fn callable_urls(policy: AddressPolicy, urls: &[String]) -> Result<Vec<String>, AppError> {
    let sorted = policy.sort_urls(urls);
    if sorted.callable.is_empty() {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIRING_CODE_MALFORMED",
            format!(
                "This pairing code names no address a machine may have: {}",
                sorted.refused.join("; ")
            ),
        ));
    }
    Ok(sorted.callable)
}

fn join_error(code: &MachineCode, error: PeerError) -> AppError {
    match error {
        PeerError::Offline(detail) => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PAIR_UNREACHABLE",
            format!("Cannot reach {} at {}", code.name, code.urls.join(", ")),
        )
        .with_public_details(json!({ "detail": detail })),
        PeerError::Rejected {
            code: Some(ref rejected),
            ..
        } if rejected == "MESH_PAIRING_CODE_INVALID" => AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIRING_CODE_INVALID",
            "The pairing code was already used or has expired: create a new one",
        ),
        rejected if rejected.is_rejected_code(identity_keys::KEY_CHANGED) => AppError::coded(
            StatusCode::CONFLICT,
            identity_keys::KEY_CHANGED,
            format!(
                "{} knows this machine by another key: unpair this machine there, then pair again",
                code.name
            ),
        ),
        other => AppError::coded(
            StatusCode::BAD_GATEWAY,
            "MESH_PAIR_FAILED",
            format!("{} refused the pairing: {other}", code.name),
        ),
    }
}

/// B: `POST /api/mesh/pair/accept`, authenticated by the code's secret.
pub async fn accept(
    state: &AppState,
    request: &PairAcceptRequest,
) -> Result<PairAcceptResponse, AppError> {
    let pools = MeshPools::from(state);
    if !state.mesh.net().machine_codes.consume(&request.secret) {
        remote_repo::record_audit(&pools.write, "mesh_pair_rejected", None, None).await?;
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIRING_CODE_INVALID",
            "Invalid or expired pairing code",
        ));
    }
    let self_id = state.mesh.self_id(&pools).await?;
    if !is_canonical_uuid(&request.node.id) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_PAIR_INVALID_MACHINE",
            "The joining machine sent an invalid machine id",
        ));
    }
    if request.node.id == self_id {
        return Err(pair_self());
    }
    admit_key(state, &request.node.id, request.node.key.as_deref()).await?;
    link(state, &self_id, &request.node, &request.token).await?;
    let token = node_tokens::mint(
        &pools.write,
        &pepper(state)?,
        &request.node.id,
        &MACHINE_SCOPES,
    )
    .await?;
    remote_repo::record_audit(&pools.write, "mesh_pair", None, Some(&request.node.id)).await?;
    state.mesh.net().wake_sync();
    Ok(PairAcceptResponse {
        node: view::self_advert(state).await?,
        token,
    })
}

/// Record a freshly paired machine: lift an older unpairing (forgetting the
/// key it had then), store its description, key and the token to call it.
async fn link(
    state: &AppState,
    self_id: &str,
    node: &super::wire::NodeAdvert,
    token: &str,
) -> Result<(), AppError> {
    let _merging = state.mesh.net().merges.lock().await;
    if revocations::is_revoked(&state.read_pool, RevocationKind::Node, &node.id).await? {
        identity_keys::forget(&state.write_pool, &node.id).await?;
    }
    revocations::lift_node(&state.write_pool, &node.id, self_id).await?;
    peers::merge_advert_checked(state, node, true).await?;
    peers::touch_seen(&state.write_pool, &node.id).await?;
    peers::mark_paired(&state.write_pool, &node.id).await?;
    store_outbound_token(state, &node.id, token).await?;
    view::refresh_origins(state).await?;
    state.mesh.net().changed("paired");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::client::PeerHttp;
    use crate::domain::mesh::wire::NodeAdvert;

    /// An older machine lists its link-local addresses in its code: the code
    /// still pairs over the others, and only a code with none left is refused.
    #[test]
    fn a_code_pairs_over_its_callable_addresses() {
        let urls = |list: &[&str]| list.iter().map(|url| url.to_string()).collect::<Vec<_>>();
        let mixed = urls(&["https://169.254.3.4:5006", "https://192.168.1.20:5006"]);
        assert_eq!(
            callable_urls(AddressPolicy::STRICT, &mixed).unwrap(),
            ["https://192.168.1.20:5006"]
        );
        let none = urls(&["https://169.254.3.4:5006", "https://127.0.0.1:5006"]);
        let refused = callable_urls(AddressPolicy::STRICT, &none).unwrap_err();
        assert!(refused
            .to_string()
            .contains("no address a machine may have"));
    }

    /// Two addresses that take the connection and never answer: the join
    /// still ends at its one deadline, not after a timeout per address.
    #[tokio::test]
    async fn a_join_ends_at_one_deadline_whatever_the_addresses() {
        let mut urls = Vec::new();
        let mut held = Vec::new();
        for _ in 0..2 {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            urls.push(format!("https://{}", listener.local_addr().unwrap()));
            held.push(tokio::spawn(async move {
                let mut streams = Vec::new();
                while let Ok((stream, _)) = listener.accept().await {
                    streams.push(stream);
                }
            }));
        }
        let target = PeerTarget {
            urls: &urls,
            fingerprint: "00",
            token: None,
            system_trust: false,
        };
        let request = PairAcceptRequest {
            secret: "s".into(),
            node: NodeAdvert {
                id: "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f".into(),
                name: "a".into(),
                os: "linux".into(),
                arch: "x86_64".into(),
                cadencr_version: "1".into(),
                headless: true,
                capabilities: None,
                urls: Vec::new(),
                fingerprint: None,
                version: "v".into(),
                key: None,
            },
            token: "t".into(),
        };
        let started = std::time::Instant::now();
        let deadline = std::time::Duration::from_millis(400);
        let http = PeerHttp::new(AddressPolicy::LOOPBACK_ALLOWED);
        let error = ask_accept(&http, &target, &request, deadline)
            .await
            .unwrap_err();
        assert!(matches!(error, PeerError::Offline(ref detail) if detail.contains("no answer")));
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
        for task in held {
            task.abort();
        }
    }
}
