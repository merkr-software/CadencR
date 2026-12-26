//! Storing what an advert says about a peer.
//!
//! A description from the peer itself (`direct`: its own sync, its pairing
//! answer) always applies; one relayed by a third machine applies only when
//! its version is newer. The endpoint (URLs and fingerprint) is what a node
//! token is sent to, so a relay is held to more:
//!
//! - every URL must be an HTTPS origin the [`AddressPolicy`] allows; the
//!   others are dropped before anything is stored;
//! - a relay never replaces a fingerprint this machine holds, and an advert
//!   that names another fingerprint leaves the URLs too: only the machine
//!   itself (or pairing again) changes its certificate;
//! - a relay may move the URLs of a known fingerprint (calls stay pinned to
//!   it), but the endpoint then counts as relayed until the machine states it
//!   again: no browser origin, no system-trust fallback for its names;
//! - the last working URL is forgotten once the advert no longer lists it;
//! - the machine key is pinned when none is (`identity_keys::learn`), by a
//!   relay only for a machine this one has no link of its own with; nothing
//!   replaces one, and a machine presenting another one is refused before
//!   its advert is merged (`identity_keys::check`).

use sqlx::SqlitePool;

use super::super::address::AddressPolicy;
use super::super::wire::NodeAdvert;
use crate::error::AppError;
use crate::state::MeshState;

/// [`merge_advert_with`] under this machine's address policy.
pub async fn merge_advert_checked(
    state: &MeshState,
    advert: &NodeAdvert,
    direct: bool,
) -> Result<bool, AppError> {
    let policy = state.node.net().http.policy();
    merge_advert_with(&state.write_pool, policy, advert, direct).await
}

/// [`merge_advert_with`] under the strict policy, for tests: the service
/// merges under its machine's policy ([`merge_advert_checked`]).
#[cfg(any(test, feature = "test-support"))]
pub async fn merge_advert(
    pool: &SqlitePool,
    advert: &NodeAdvert,
    direct: bool,
) -> Result<bool, AppError> {
    merge_advert_with(pool, AddressPolicy::STRICT, advert, direct).await
}

/// Store what `advert` says about a peer (see the module rules). Never
/// touches this machine's own row. Returns whether the stored row changed.
async fn merge_advert_with(
    pool: &SqlitePool,
    policy: AddressPolicy,
    advert: &NodeAdvert,
    direct: bool,
) -> Result<bool, AppError> {
    let (changed, key_pinned) = upsert_advert(pool, policy, advert, direct).await?;
    if !key_pinned && advert.key.is_some() {
        super::super::identity_keys::learn(pool, &advert.id, advert.key.as_deref(), direct).await?;
    }
    Ok(changed)
}

/// The upsert; also whether a key is already pinned for the machine (or it
/// is this machine), so nothing is left to learn.
async fn upsert_advert(
    pool: &SqlitePool,
    policy: AddressPolicy,
    advert: &NodeAdvert,
    direct: bool,
) -> Result<(bool, bool), AppError> {
    let urls = checked_urls(policy, advert);
    let capabilities = advert
        .capabilities
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| AppError::internal(format!("cannot serialize capabilities: {error}")))?;
    let mut tx = pool.begin().await?;
    let held = held(&mut tx, &advert.id).await?;
    let key_pinned = held
        .as_ref()
        .is_some_and(|held| held.is_self || held.identity_key.is_some());
    let endpoint = match &held {
        None => Endpoint {
            urls,
            fingerprint: advert.fingerprint.clone(),
            from_self: direct,
            base_url: None,
        },
        Some(held) if held.is_self => return Ok((false, key_pinned)),
        Some(held) if !direct && !is_newer(held, &advert.version) => {
            return Ok((false, key_pinned))
        }
        Some(held) => endpoint(held, urls, advert.fingerprint.as_deref(), direct),
    };
    let urls_json = serde_json::to_string(&endpoint.urls)
        .map_err(|error| AppError::internal(format!("cannot serialize URLs: {error}")))?;
    let result = sqlx::query(
        "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, headless, is_self, \
             capabilities, urls, fingerprint, advert_version, endpoint_from_self, base_url) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9, ?10, ?11, ?12) \
         ON CONFLICT(id) DO UPDATE SET \
             name = excluded.name, os = excluded.os, arch = excluded.arch, \
             cadencr_version = excluded.cadencr_version, headless = excluded.headless, \
             capabilities = excluded.capabilities, urls = excluded.urls, \
             fingerprint = excluded.fingerprint, advert_version = excluded.advert_version, \
             endpoint_from_self = excluded.endpoint_from_self, base_url = excluded.base_url, \
             updated_at = datetime('now') \
         WHERE is_self = 0 \
             AND (name, os, arch, cadencr_version, headless, coalesce(capabilities, ''), \
                  coalesce(urls, ''), coalesce(fingerprint, ''), coalesce(advert_version, ''), \
                  endpoint_from_self, coalesce(base_url, '')) \
             IS NOT (excluded.name, excluded.os, excluded.arch, excluded.cadencr_version, \
                  excluded.headless, coalesce(excluded.capabilities, ''), excluded.urls, \
                  coalesce(excluded.fingerprint, ''), excluded.advert_version, \
                  excluded.endpoint_from_self, coalesce(excluded.base_url, ''))",
    )
    .bind(&advert.id)
    .bind(&advert.name)
    .bind(&advert.os)
    .bind(&advert.arch)
    .bind(&advert.cadencr_version)
    .bind(advert.headless)
    .bind(capabilities)
    .bind(urls_json)
    .bind(endpoint.fingerprint)
    .bind(&advert.version)
    .bind(endpoint.from_self)
    .bind(endpoint.base_url)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((result.rows_affected() > 0, key_pinned))
}

/// The advert's URLs this machine accepts, as origins, without duplicates.
fn checked_urls(policy: AddressPolicy, advert: &NodeAdvert) -> Vec<String> {
    let sorted = policy.sort_urls(&advert.urls);
    // A peer's word, not this machine's error: the address is left out and
    // the rest of the advert still applies. Debug: an older peer offers its
    // link-local addresses on every sync.
    for why in &sorted.refused {
        tracing::debug!(machine = %advert.id, %why, "refused an advertised address");
    }
    sorted.callable
}

struct Held {
    is_self: bool,
    urls: Vec<String>,
    fingerprint: Option<String>,
    advert_version: Option<String>,
    from_self: bool,
    base_url: Option<String>,
    identity_key: Option<String>,
}

struct Endpoint {
    urls: Vec<String>,
    fingerprint: Option<String>,
    from_self: bool,
    base_url: Option<String>,
}

type HeldRow = (
    bool,
    Option<String>,
    Option<String>,
    Option<String>,
    bool,
    Option<String>,
    Option<String>,
);

async fn held(tx: &mut sqlx::SqliteConnection, id: &str) -> Result<Option<Held>, AppError> {
    let row: Option<HeldRow> = sqlx::query_as(
        "SELECT is_self, urls, fingerprint, advert_version, endpoint_from_self, base_url, \
         identity_key FROM mesh_nodes WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(tx)
    .await?;
    let Some((is_self, urls, fingerprint, advert_version, from_self, base_url, identity_key)) = row
    else {
        return Ok(None);
    };
    let urls = match urls.as_deref() {
        Some(json) => serde_json::from_str(json).map_err(|error| {
            AppError::internal(format!("machine {id} has unreadable URLs: {error}"))
        })?,
        None => Vec::new(),
    };
    Ok(Some(Held {
        is_self,
        urls,
        fingerprint,
        advert_version,
        from_self,
        base_url,
        identity_key,
    }))
}

fn is_newer(held: &Held, version: &str) -> bool {
    held.advert_version
        .as_deref()
        .is_none_or(|held| version > held)
}

fn endpoint(held: &Held, urls: Vec<String>, fingerprint: Option<&str>, direct: bool) -> Endpoint {
    let (urls, fingerprint, from_self) = if direct {
        let fingerprint = fingerprint.map(str::to_string).or(held.fingerprint.clone());
        (urls, fingerprint, true)
    } else if matches!((&held.fingerprint, fingerprint), (Some(held), Some(new)) if held != new) {
        (held.urls.clone(), held.fingerprint.clone(), held.from_self)
    } else {
        let fingerprint = held.fingerprint.clone().or(fingerprint.map(str::to_string));
        let unchanged = urls == held.urls && fingerprint == held.fingerprint;
        (urls, fingerprint, held.from_self && unchanged)
    };
    let base_url = held.base_url.clone().filter(|base| urls.contains(base));
    Endpoint {
        urls,
        fingerprint,
        from_self,
        base_url,
    }
}

#[cfg(test)]
mod tests {
    use super::super::get;
    use super::*;

    fn advert(id: &str, name: &str, version: &str) -> NodeAdvert {
        NodeAdvert {
            id: id.into(),
            name: name.into(),
            os: "linux".into(),
            arch: "x86_64".into(),
            cadencr_version: "1.0.0".into(),
            headless: true,
            capabilities: None,
            urls: vec!["https://10.0.0.2:5006".into()],
            fingerprint: Some("AB".into()),
            version: version.into(),
            key: None,
        }
    }

    #[tokio::test]
    async fn relayed_descriptions_only_replace_older_ones() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        assert!(
            merge_advert(&pool, &advert("p", "Box", "2026-12-11 10:00:00"), false)
                .await
                .unwrap()
        );
        assert!(
            !merge_advert(&pool, &advert("p", "Box", "2026-12-11 10:00:00"), false)
                .await
                .unwrap(),
            "no change"
        );
        assert!(
            merge_advert(&pool, &advert("p", "Renamed", "2026-12-11 11:00:00"), false)
                .await
                .unwrap()
        );
        assert!(
            !merge_advert(&pool, &advert("p", "Stale", "2026-12-11 10:30:00"), false)
                .await
                .unwrap()
        );
        assert_eq!(get(&pool, "p").await.unwrap().unwrap().name, "Renamed");
        // The machine itself is authoritative, whatever the version says.
        assert!(
            merge_advert(&pool, &advert("p", "Own word", "2026-12-11 09:00:00"), true)
                .await
                .unwrap()
        );
        assert_eq!(get(&pool, "p").await.unwrap().unwrap().name, "Own word");
    }

    #[tokio::test]
    async fn only_https_origins_on_machine_addresses_are_stored() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let mut sent = advert("p", "Box", "v1");
        sent.urls = vec![
            "http://10.0.0.2:5006".into(),
            "https://127.0.0.1:5006".into(),
            "https://169.254.169.254".into(),
            "https://Box.ts.net/".into(),
            "https://box.ts.net".into(),
            "https://10.0.0.2:5006/api".into(),
            "https://10.0.0.3:5006".into(),
        ];
        merge_advert(&pool, &sent, true).await.unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert_eq!(row.urls, ["https://box.ts.net", "https://10.0.0.3:5006"]);
        // Tests and one-host meshes opt in to loopback explicitly.
        sent.version = "v2".into();
        merge_advert_with(&pool, AddressPolicy::LOOPBACK_ALLOWED, &sent, true)
            .await
            .unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert!(row.urls.contains(&"https://127.0.0.1:5006".to_string()));
    }

    /// A relay cannot move a machine to another certificate, and URLs it
    /// moves stay pinned and count as relayed until the machine speaks.
    #[tokio::test]
    async fn a_relay_never_replaces_the_endpoint_the_machine_stated() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        merge_advert(&pool, &advert("p", "Box", "2026-12-12 08:00:00"), true)
            .await
            .unwrap();
        super::super::record_call(&pool, "p", Ok("https://10.0.0.2:5006"))
            .await
            .unwrap();
        let mut hijack = advert("p", "Box", "2026-12-12 09:00:00");
        hijack.urls = vec!["https://10.6.6.6:5006".into()];
        hijack.fingerprint = Some("EVIL".into());
        merge_advert(&pool, &hijack, false).await.unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert_eq!(row.fingerprint.as_deref(), Some("AB"));
        assert_eq!(row.urls, ["https://10.0.0.2:5006"]);
        assert!(row.endpoint_from_self);
        assert_eq!(row.candidate_urls(), ["https://10.0.0.2:5006"]);

        // A new address under the same certificate (DHCP): taken, relayed.
        let mut moved = advert("p", "Box", "2026-12-12 10:00:00");
        moved.urls = vec!["https://10.0.0.9:5006".into()];
        merge_advert(&pool, &moved, false).await.unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert_eq!(row.fingerprint.as_deref(), Some("AB"));
        assert!(!row.endpoint_from_self);
        assert_eq!(row.base_url, None, "the old working URL is retired");
        assert_eq!(row.candidate_urls(), ["https://10.0.0.9:5006"]);

        // The machine itself states it again, a new certificate included.
        let mut own = advert("p", "Box", "2026-12-12 11:00:00");
        own.urls = vec!["https://10.0.0.9:5006".into()];
        own.fingerprint = Some("CD".into());
        merge_advert(&pool, &own, true).await.unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert_eq!(row.fingerprint.as_deref(), Some("CD"));
        assert!(row.endpoint_from_self);
    }

    #[tokio::test]
    async fn an_advert_never_rewrites_this_machine() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        sqlx::query("INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, is_self) VALUES ('me', 'Me', 'macos', 'aarch64', '1', 1)")
            .execute(&pool)
            .await
            .unwrap();
        assert!(
            !merge_advert(&pool, &advert("me", "Hijack", "2999-01-01 00:00:00"), true)
                .await
                .unwrap()
        );
    }
}
