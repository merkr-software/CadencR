//! One sync exchange, the same in both directions: each side sends its own
//! description, its peers, its revocations and introductions, and merges
//! what the other sent.
//!
//! Merge order: revocations first (so a revoked device or machine never gets
//! through on what follows), then the sender's own description (it is
//! authoritative about itself), then the peers it relays (newer description
//! wins; an unknown machine is introduced), then introductions, then the
//! projects' preferred machines (`project_pins`), outside the merge lock.

use std::collections::HashSet;

use super::client::PeerError;
use super::peers::{self, PeerRow};
use super::remote_routes::INTRODUCTION_NOT_NEEDED;
use super::revocations::{self};
use super::scopes::MACHINE_SCOPES;
use super::wire::{
    IntroduceRequest, IntroduceResponse, Introduction, PeerReport, RevocationKind, SyncPayload,
};
use super::{node_tokens, pepper, project_pins, revoke, seal, view, MeshPools};
use crate::app_state::AppState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;
use crate::shared::cross_machine_id::is_canonical_uuid;

/// How long an introduction may take: a peer waiting for its sync answer
/// must get it well within its own request timeout.
const INTRODUCE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

pub fn outbound_context(node_id: &str) -> String {
    format!("outbound:{node_id}")
}

/// The raw token to call `peer`, if this machine holds one.
pub fn outbound_token(pepper: &[u8], peer: &PeerRow) -> Result<Option<String>, AppError> {
    peer.outbound_token
        .as_deref()
        .map(|sealed| seal::unseal(pepper, &outbound_context(&peer.id), sealed))
        .transpose()
}

pub async fn store_outbound_token(
    state: &AppState,
    node_id: &str,
    raw: &str,
) -> Result<(), AppError> {
    let sealed = seal::seal(&pepper(state)?, &outbound_context(node_id), raw)?;
    peers::set_outbound_token(&state.write_pool, node_id, Some(&sealed)).await
}

/// What this machine sends to a peer. The list includes the receiver itself,
/// so it learns whether this machine holds a token to call it.
pub async fn build_payload(
    state: &AppState,
    introductions: Vec<Introduction>,
) -> Result<SyncPayload, AppError> {
    let node = view::self_advert(state).await?;
    let peers = peers::list(&state.read_pool)
        .await?
        .into_iter()
        .map(|peer| PeerReport {
            node: peer.advert(),
            last_seen_at: peer.last_seen_at.clone(),
            linked: peer.linked(),
        })
        .collect();
    Ok(SyncPayload {
        node,
        peers,
        revocations: revocations::list(&state.read_pool).await?,
        introductions,
        load: Some(super::load::self_advert(state).await),
        project_pins: project_pins::outgoing(state).await?,
    })
}

/// Merge what the authenticated peer `from` sent. Returns whether anything
/// clients show changed.
pub async fn apply_payload(
    state: &AppState,
    from: &str,
    payload: &SyncPayload,
) -> Result<bool, AppError> {
    if payload.node.id != from {
        return Err(AppError::coded(
            axum::http::StatusCode::BAD_REQUEST,
            "MESH_SYNC_IDENTITY_MISMATCH",
            "The sync describes another machine than the one calling",
        ));
    }
    let _merging = state.mesh.net().merges.lock().await;
    // An unpaired machine is refused before anything it sent is merged, and
    // again if what it sent says it is unpaired.
    if is_unpaired(state, from).await? {
        return Err(node_revoked());
    }
    let mut changed = revoke::merge_and_apply(state, from, &payload.revocations).await?;
    if is_unpaired(state, from).await? {
        return Err(node_revoked());
    }
    let self_id = state.mesh.self_id(&MeshPools::from(state)).await?;
    changed |= peers::merge_advert_checked(state, &payload.node, true).await?;
    peers::touch_seen(&state.write_pool, from).await?;
    state.mesh.net().loads.record(from, payload.load.as_ref());
    let mut linked = HashSet::new();
    for report in &payload.peers {
        let id = &report.node.id;
        if report.linked {
            linked.insert(id.clone());
        }
        if *id == self_id || !is_canonical_uuid(id) || is_unpaired(state, id).await? {
            continue;
        }
        changed |= peers::merge_advert_checked(state, &report.node, false).await?;
        if let Some(seen) = &report.last_seen_at {
            peers::merge_seen(&state.write_pool, id, seen).await?;
        }
    }
    state.mesh.net().set_links(from, linked);
    for introduction in &payload.introductions {
        changed |= accept_introduction(state, from, &self_id, introduction).await?;
    }
    view::refresh_origins(state).await?;
    drop(_merging);
    // Boxed: inline, its state would join every sync future's, which nests
    // deep enough (an inbound sync answered while an outbound one waits) to
    // overflow a 2 MiB thread stack in a debug build.
    Box::pin(project_pins::merge(state, &payload.project_pins)).await?;
    Ok(changed)
}

fn node_revoked() -> AppError {
    AppError::coded(
        axum::http::StatusCode::FORBIDDEN,
        "MESH_NODE_REVOKED",
        "This machine was unpaired from the mesh",
    )
}

async fn is_unpaired(state: &AppState, id: &str) -> Result<bool, AppError> {
    revocations::is_revoked(&state.read_pool, RevocationKind::Node, id).await
}

async fn accept_introduction(
    state: &AppState,
    from: &str,
    self_id: &str,
    introduction: &Introduction,
) -> Result<bool, AppError> {
    let node = &introduction.node;
    if node.id == self_id || !is_canonical_uuid(&node.id) || is_unpaired(state, &node.id).await? {
        return Ok(false);
    }
    // Only the machine itself may hand out a description that overrides
    // what this machine holds; a relayed one follows the version rule.
    peers::merge_advert_checked(state, node, node.id == from).await?;
    store_outbound_token(state, &node.id, &introduction.token).await?;
    let detail = format!("{} via {from}", node.id);
    remote_repo::record_audit(&state.write_pool, "mesh_introduced", None, Some(&detail)).await?;
    Ok(true)
}

/// Introductions for `target`: a token to call this machine when `target`
/// said it holds none, and, for each peer this machine can call that
/// `target` is not linked to, a token that peer mints for `target`.
/// Nothing until `target` has reported its links once.
pub async fn introductions_for(
    state: &AppState,
    target: &PeerRow,
) -> Result<Vec<Introduction>, AppError> {
    let Some(links) = state.mesh.net().links_of(&target.id) else {
        return Ok(Vec::new());
    };
    // No credential leaves before this machine's revocations are in.
    if !state.mesh.net().gate.is_open() {
        return Ok(Vec::new());
    }
    let pepper = pepper(state)?;
    let mut introductions = Vec::new();
    let self_id = state.mesh.self_id(&MeshPools::from(state)).await?;
    if !links.contains(&self_id) {
        let token =
            node_tokens::mint(&state.write_pool, &pepper, &target.id, &MACHINE_SCOPES).await?;
        introductions.push(Introduction {
            node: view::self_advert(state).await?,
            token,
        });
    }
    // Only peers this machine reached last time, asked at once and briefly:
    // this also runs while a peer waits for the answer to its sync.
    let mut asks = Vec::new();
    for peer in peers::list(&state.read_pool).await? {
        if peer.id == target.id
            || links.contains(&peer.id)
            || peer.fingerprint.is_none()
            || peer.last_error.is_some()
            || state.mesh.net().last_call_failed(&peer.id)
        {
            continue;
        }
        if let Some(token) = outbound_token(&pepper, &peer)? {
            asks.push((peer, token));
        }
    }
    let answers = futures::future::join_all(asks.iter().map(|(peer, token)| async move {
        tokio::time::timeout(INTRODUCE_TIMEOUT, introduce(state, peer, token, target)).await
    }))
    .await;
    for ((peer, _), answer) in asks.iter().zip(answers) {
        match answer {
            Ok(Ok(minted)) => introductions.push(Introduction {
                node: peer.advert(),
                token: minted,
            }),
            // That peer links with the target by itself.
            Ok(Err(PeerError::Rejected {
                code: Some(code), ..
            })) if code == INTRODUCTION_NOT_NEEDED => {}
            // Recorded on the peer: the next rounds skip it until it answers
            // a sync again, and clients see why.
            Ok(Err(error)) => {
                let message = format!("introduction refused: {error}");
                peers::record_call(&state.write_pool, &peer.id, Err(&message)).await?;
            }
            Err(_) => {
                let message = "introduction timed out".to_string();
                peers::record_call(&state.write_pool, &peer.id, Err(&message)).await?;
            }
        }
    }
    Ok(introductions)
}

async fn introduce(
    state: &AppState,
    peer: &PeerRow,
    token: &str,
    target: &PeerRow,
) -> Result<String, PeerError> {
    let request = IntroduceRequest {
        node: target.advert(),
    };
    let (answer, _): (IntroduceResponse, String) = state
        .mesh
        .net()
        .http
        .post_to_peer(peer, token, "/api/mesh/introduce", &request)
        .await?;
    Ok(answer.token)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::wire::{NodeAdvert, RevocationRecord};

    async fn state() -> AppState {
        AppState::with_pool(crate::shared::test_query_plan::migrated_pool().await)
    }

    fn advert(id: &str, name: &str, version: &str) -> NodeAdvert {
        NodeAdvert {
            id: id.into(),
            name: name.into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            cadencr_version: "1.0.0".into(),
            headless: true,
            capabilities: None,
            urls: vec![format!("https://{name}.example:5006")],
            fingerprint: Some("AB".into()),
            version: version.into(),
        }
    }

    fn payload(
        from: NodeAdvert,
        peers: Vec<PeerReport>,
        revocations: Vec<RevocationRecord>,
    ) -> SyncPayload {
        SyncPayload {
            node: from,
            peers,
            revocations,
            introductions: Vec::new(),
            load: None,
            project_pins: Vec::new(),
        }
    }

    const B: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";
    const C: &str = "1b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";

    #[tokio::test]
    async fn a_relayed_unknown_machine_is_introduced_and_this_machine_is_never_rewritten() {
        let state = state().await;
        let me = state.mesh.self_id(&MeshPools::from(&state)).await.unwrap();
        let report = |node: NodeAdvert, linked| PeerReport {
            node,
            last_seen_at: Some("2026-12-11 10:00:00".into()),
            linked,
        };
        let sent = payload(
            advert(B, "b", "2026-12-11 09:00:00"),
            vec![
                report(advert(C, "c", "2026-12-11 09:00:00"), true),
                report(advert(&me, "hijack", "2999-01-01 00:00:00"), true),
            ],
            Vec::new(),
        );
        assert!(apply_payload(&state, B, &sent).await.unwrap());
        let c = peers::get(&state.read_pool, C).await.unwrap().unwrap();
        assert_eq!(c.name, "c");
        assert!(!c.linked(), "an introduced machine has no token yet");
        assert_eq!(c.last_seen_at.as_deref(), Some("2026-12-11 10:00:00"));
        assert_ne!(
            state
                .mesh
                .info(&MeshPools::from(&state))
                .await
                .unwrap()
                .name,
            "hijack"
        );
        assert_eq!(
            state.mesh.net().links_of(B).unwrap(),
            HashSet::from([C.to_string(), me])
        );
        // A newer description relayed by B renames C; an older one does not.
        let renamed = payload(
            advert(B, "b", "2026-12-11 09:00:00"),
            vec![report(advert(C, "renamed", "2026-12-11 11:00:00"), true)],
            Vec::new(),
        );
        apply_payload(&state, B, &renamed).await.unwrap();
        let stale = payload(
            advert(B, "b", "2026-12-11 09:00:00"),
            vec![report(advert(C, "stale", "2026-12-11 10:30:00"), true)],
            Vec::new(),
        );
        apply_payload(&state, B, &stale).await.unwrap();
        assert_eq!(
            peers::get(&state.read_pool, C).await.unwrap().unwrap().name,
            "renamed"
        );
    }

    /// Only a machine's own word admits its origins: B's URLs do, the C
    /// that B relays does not.
    #[tokio::test]
    async fn only_origins_a_machine_stated_itself_are_admitted() {
        let state = state().await;
        let report = PeerReport {
            node: advert(C, "c", "v"),
            last_seen_at: None,
            linked: true,
        };
        let sent = payload(advert(B, "b", "v"), vec![report], Vec::new());
        apply_payload(&state, B, &sent).await.unwrap();
        let origins = &state.mesh.net().origins;
        assert!(origins.contains("https://b.example:5006"));
        assert!(!origins.contains("https://c.example:5006"));
    }

    /// While the gate is closed nothing hands out a credential: a peer that
    /// lacks a token for this machine gets none until revocations are in.
    #[tokio::test]
    async fn no_introduction_leaves_while_the_gate_is_closed() {
        let state = state().await;
        apply_payload(
            &state,
            B,
            &payload(advert(B, "b", "v"), Vec::new(), Vec::new()),
        )
        .await
        .unwrap();
        let b = peers::get(&state.read_pool, B).await.unwrap().unwrap();
        state.mesh.net().gate.close_for_startup();
        assert!(introductions_for(&state, &b).await.unwrap().is_empty());
        state.mesh.net().gate.wait_for(HashSet::new());
        assert_eq!(introductions_for(&state, &b).await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_peer_load_round_trips_and_an_older_peer_reads_as_none() {
        let state = state().await;
        let mut sent = payload(advert(B, "b", "v"), Vec::new(), Vec::new());
        sent.load = Some(crate::domain::mesh::load::LoadAdvert {
            running_agents: 3,
            max_parallel: Some(4),
            on_battery: Some(true),
        });
        // Over the wire, as a peer sends it.
        let wire: SyncPayload =
            serde_json::from_value(serde_json::to_value(&sent).unwrap()).unwrap();
        apply_payload(&state, B, &wire).await.unwrap();
        let load = state.mesh.net().loads.get(B).unwrap();
        assert_eq!(
            (load.running_agents, load.max_parallel, load.on_battery),
            (3, Some(4), Some(true))
        );
        // A CadencR that predates the load signal sends no `load` key.
        let mut old =
            serde_json::to_value(payload(advert(B, "b", "v"), Vec::new(), Vec::new())).unwrap();
        assert!(old.as_object_mut().unwrap().remove("load").is_none());
        let old: SyncPayload = serde_json::from_value(old).unwrap();
        assert_eq!(old.load, None);
        apply_payload(&state, B, &old).await.unwrap();
        assert_eq!(state.mesh.net().loads.get(B), None);
        // This machine always advertises its own.
        let ours = build_payload(&state, Vec::new()).await.unwrap();
        assert_eq!(ours.load.unwrap().running_agents, 0);
    }

    #[tokio::test]
    async fn revocations_apply_before_the_rest_and_a_sender_speaks_only_for_itself() {
        let state = state().await;
        let mismatch = payload(advert(C, "c", "v"), Vec::new(), Vec::new());
        let error = apply_payload(&state, B, &mismatch).await.unwrap_err();
        assert_eq!(error.code(), "MESH_SYNC_IDENTITY_MISMATCH");

        // B relays that C was unpaired, and still lists C: C stays out.
        let unpaired = RevocationRecord {
            kind: RevocationKind::Node,
            subject: C.into(),
            revoked_at: revocations::now_stamp(),
            lifted_at: None,
            origin_node_id: B.into(),
        };
        let report = PeerReport {
            node: advert(C, "c", "v"),
            last_seen_at: None,
            linked: true,
        };
        let sent = payload(advert(B, "b", "v"), vec![report], vec![unpaired.clone()]);
        apply_payload(&state, B, &sent).await.unwrap();
        assert!(peers::get(&state.read_pool, C).await.unwrap().is_none());
        assert!(peers::get(&state.read_pool, B).await.unwrap().is_some());
        // The unpaired machine itself is refused, lift included: nothing it
        // sends is merged.
        let lift = RevocationRecord {
            lifted_at: Some("2999-01-01T00:00:00.000Z".into()),
            ..unpaired
        };
        let from_c = payload(advert(C, "c", "v"), Vec::new(), vec![lift.clone()]);
        let refused = apply_payload(&state, C, &from_c).await.unwrap_err();
        assert_eq!(refused.code(), "MESH_NODE_REVOKED");
        assert!(is_unpaired(&state, C).await.unwrap());
        // Relayed by B, a lift stamped far ahead is dropped: it could
        // otherwise outrank every later unpairing.
        let relayed = payload(advert(B, "b", "v"), Vec::new(), vec![lift]);
        apply_payload(&state, B, &relayed).await.unwrap();
        assert!(is_unpaired(&state, C).await.unwrap());
    }
}
