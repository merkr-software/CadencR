//! This machine's advert and the node list clients read.

use std::collections::HashSet;

use serde::Serialize;
use utoipa::ToSchema;

use super::load::{self, NodeLoad};
use super::models::{NodeCapabilities, ONLINE_WINDOW_SECS};
use super::peers::{self, PeerRow};
use super::wire::NodeAdvert;
use super::MeshPools;
use crate::app_state::AppState;
use crate::domain::remote::RemoteInfo;
use crate::error::AppError;

/// One machine of the mesh, as `GET /api/mesh/nodes` lists it.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct MeshNode {
    pub id: String,
    pub name: String,
    pub os: String,
    pub arch: String,
    pub cadencr_version: String,
    pub headless: bool,
    pub is_self: bool,
    pub capabilities: Option<NodeCapabilities>,
    /// `https://host[:port]` the machine answers on (LAN addresses, then its
    /// tunnel host); empty while its remote access is off.
    pub urls: Vec<String>,
    /// SHA-256 of its TLS certificate, to pin when calling it.
    pub fingerprint: Option<String>,
    /// The machine stated `urls` itself (a pairing code, its own sync), not
    /// a relay: only then may one of its DNS names pass on the web PKI (a
    /// tunnel's certificate) instead of `fingerprint`. True for this machine.
    pub urls_from_self: bool,
    /// Always true for this machine.
    pub online: bool,
    pub last_seen_at: Option<String>,
    /// This machine holds a node token to call it (false for this machine).
    pub linked: bool,
    /// Why this machine's last call to it failed.
    pub last_error: Option<String>,
    /// How busy it is: live for this machine, a peer's last sync otherwise;
    /// `null` for a peer not heard from lately or whose CadencR predates it.
    pub load: Option<NodeLoad>,
}

/// URLs this machine answers on while its remote listener runs.
pub fn advertised_urls(info: &RemoteInfo) -> Vec<String> {
    let mut urls: Vec<String> = info
        .lan_ips
        .iter()
        .map(|ip| match ip {
            std::net::IpAddr::V4(v4) => format!("https://{v4}:{}", info.port),
            std::net::IpAddr::V6(v6) => format!("https://[{v6}]:{}", info.port),
        })
        .collect();
    if let Some(host) = &info.tunnel_host {
        urls.push(format!("https://{host}"));
    }
    urls
}

/// This machine as it describes itself to peers, after recording its current
/// reachability (a change bumps its advert version).
pub async fn self_advert(state: &AppState) -> Result<NodeAdvert, AppError> {
    let pools = MeshPools::from(state);
    let info = state.mesh.info(&pools).await?;
    let remote = state.remote.status().await;
    let policy = state.mesh.net().http.policy();
    let urls = match &remote {
        Some(info) => {
            let mut urls = advertised_urls(info);
            urls.extend(state.mesh.extra_urls().iter().cloned());
            // Peers refuse a link-local or loopback address (a Thunderbolt
            // bridge, a self-assigned interface): never offer one.
            policy.sort_urls(&urls).callable
        }
        None => Vec::new(),
    };
    let fingerprint = remote.map(|info| info.fingerprint);
    peers::set_self_reachability(&pools.write, &info.id, &urls, fingerprint.as_deref()).await?;
    let info = state.mesh.info(&pools).await?;
    Ok(NodeAdvert {
        id: info.id,
        name: info.name,
        os: info.os,
        arch: info.arch,
        cadencr_version: info.cadencr_version,
        headless: info.headless,
        capabilities: info.capabilities,
        urls,
        fingerprint,
        version: info.updated_at,
        key: Some(state.mesh.machine_key(&pools).await?.public().to_string()),
    })
}

fn is_recent(last_seen_at: Option<&str>) -> bool {
    let Some(seen) = last_seen_at
        .and_then(|seen| chrono::NaiveDateTime::parse_from_str(seen, "%Y-%m-%d %H:%M:%S").ok())
    else {
        return false;
    };
    chrono::Utc::now().naive_utc() - seen <= chrono::TimeDelta::seconds(ONLINE_WINDOW_SECS)
}

fn peer_node(row: PeerRow, last_call_failed: bool, load: Option<NodeLoad>) -> MeshNode {
    MeshNode {
        load,
        online: !last_call_failed && is_recent(row.last_seen_at.as_deref()),
        linked: row.linked(),
        id: row.id,
        name: row.name,
        os: row.os,
        arch: row.arch,
        cadencr_version: row.cadencr_version,
        headless: row.headless,
        is_self: false,
        capabilities: row.capabilities,
        urls: row.urls,
        fingerprint: row.fingerprint,
        urls_from_self: row.endpoint_from_self,
        last_seen_at: row.last_seen_at,
        last_error: row.last_error,
    }
}

/// This machine first, then every paired peer.
pub async fn nodes(state: &AppState) -> Result<Vec<MeshNode>, AppError> {
    let me = self_advert(state).await?;
    let info = state.mesh.info(&MeshPools::from(state)).await?;
    let mut nodes = vec![MeshNode {
        id: me.id,
        name: me.name,
        os: me.os,
        arch: me.arch,
        cadencr_version: me.cadencr_version,
        headless: me.headless,
        is_self: true,
        capabilities: me.capabilities,
        urls: me.urls,
        fingerprint: me.fingerprint,
        urls_from_self: true,
        online: true,
        last_seen_at: info.last_seen_at,
        linked: false,
        last_error: None,
        load: Some(load::self_load(state).await),
    }];
    nodes.extend(peers::list(&state.read_pool).await?.into_iter().map(|row| {
        let net = state.mesh.net();
        let failed = net.last_call_failed(&row.id);
        let load = net.loads.get(&row.id);
        peer_node(row, failed, load)
    }));
    Ok(nodes)
}

/// The paired machines [`nodes`] reports online, without building this
/// machine's own advert.
pub async fn online_peer_ids(state: &AppState) -> Result<HashSet<String>, AppError> {
    let net = state.mesh.net();
    Ok(peers::list(&state.read_pool)
        .await?
        .into_iter()
        .filter(|row| !net.last_call_failed(&row.id) && is_recent(row.last_seen_at.as_deref()))
        .map(|row| row.id)
        .collect())
}

/// Recompute the origins the remote listener accepts from paired peers' URLs,
/// only those the machine stated itself: a relay's word admits no origin.
pub async fn refresh_origins(state: &AppState) -> Result<(), AppError> {
    let policy = state.mesh.net().http.policy();
    let mut origins: Vec<String> = peers::list(&state.read_pool)
        .await?
        .iter()
        .filter(|peer| peer.endpoint_from_self)
        .flat_map(|peer| {
            peer.urls
                .iter()
                .filter_map(|url| policy.peer_origin(url).ok())
        })
        .collect();
    origins.sort();
    origins.dedup();
    state.mesh.net().origins.replace(origins);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn advertised_urls_list_lan_then_tunnel() {
        let info = RemoteInfo {
            fingerprint: "AB".into(),
            port: 5006,
            lan_ips: vec!["192.168.1.20".parse().unwrap(), "fd00::1".parse().unwrap()],
            tunnel_host: Some("studio.ts.net".into()),
        };
        assert_eq!(
            advertised_urls(&info),
            [
                "https://192.168.1.20:5006",
                "https://[fd00::1]:5006",
                "https://studio.ts.net"
            ]
        );
    }

    /// The app window lets a DNS name pass on the web PKI only for URLs the
    /// machine stated itself: the list says which, per machine.
    #[tokio::test]
    async fn the_list_says_whether_the_machine_stated_its_urls_itself() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let advert = |version: &str| NodeAdvert {
            id: "p".into(),
            name: "Box".into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            cadencr_version: "1.0.0".into(),
            headless: true,
            capabilities: None,
            urls: vec!["https://box.ts.net".into()],
            fingerprint: Some("AB".into()),
            version: version.into(),
            key: None,
        };
        let listed = || async {
            let row = peers::get(&pool, "p").await.unwrap().unwrap();
            peer_node(row, false, None).urls_from_self
        };
        peers::merge_advert(&pool, &advert("2026-12-12 08:00:00"), false)
            .await
            .unwrap();
        assert!(!listed().await, "relayed");
        peers::merge_advert(&pool, &advert("2026-12-12 09:00:00"), true)
            .await
            .unwrap();
        assert!(listed().await, "stated by the machine");
    }

    #[test]
    fn a_peer_is_online_when_heard_from_recently() {
        let format = |delta: i64| {
            (chrono::Utc::now().naive_utc() - chrono::TimeDelta::seconds(delta))
                .format("%Y-%m-%d %H:%M:%S")
                .to_string()
        };
        assert!(is_recent(Some(&format(10))));
        assert!(!is_recent(Some(&format(ONLINE_WINDOW_SECS + 30))));
        assert!(!is_recent(None));
        assert!(!is_recent(Some("garbage")));
    }
}
