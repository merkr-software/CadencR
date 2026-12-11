//! Peer rows of `mesh_nodes`: descriptions merged from syncs, the sealed
//! token to call each peer, and where the last call went.

use sqlx::SqlitePool;

use super::models::NodeCapabilities;
use super::wire::NodeAdvert;
use crate::error::AppError;

/// A peer as this machine stores it. Unpaired (revoked) machines are left
/// out of every list.
#[derive(Debug, Clone)]
pub struct PeerRow {
    pub id: String,
    pub name: String,
    pub os: String,
    pub arch: String,
    pub cadencr_version: String,
    pub headless: bool,
    pub capabilities: Option<NodeCapabilities>,
    pub urls: Vec<String>,
    pub base_url: Option<String>,
    pub fingerprint: Option<String>,
    /// Sealed (`seal::seal`) node token to call the peer.
    pub outbound_token: Option<String>,
    pub advert_version: Option<String>,
    pub last_seen_at: Option<String>,
    pub last_error: Option<String>,
}

impl PeerRow {
    pub fn linked(&self) -> bool {
        self.outbound_token.is_some()
    }

    /// The URLs to try, the last one that worked first.
    pub fn candidate_urls(&self) -> Vec<String> {
        let mut urls: Vec<String> = self.base_url.iter().cloned().collect();
        urls.extend(
            self.urls
                .iter()
                .filter(|url| Some(*url) != self.base_url.as_ref())
                .cloned(),
        );
        urls
    }

    pub fn advert(&self) -> NodeAdvert {
        NodeAdvert {
            id: self.id.clone(),
            name: self.name.clone(),
            os: self.os.clone(),
            arch: self.arch.clone(),
            cadencr_version: self.cadencr_version.clone(),
            headless: self.headless,
            capabilities: self.capabilities.clone(),
            urls: self.urls.clone(),
            fingerprint: self.fingerprint.clone(),
            version: self.advert_version.clone().unwrap_or_default(),
        }
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    name: String,
    os: String,
    arch: String,
    cadencr_version: String,
    headless: bool,
    capabilities: Option<String>,
    urls: Option<String>,
    base_url: Option<String>,
    fingerprint: Option<String>,
    outbound_token: Option<String>,
    advert_version: Option<String>,
    last_seen_at: Option<String>,
    last_error: Option<String>,
}

const NOT_REVOKED: &str = "NOT EXISTS (SELECT 1 FROM mesh_revocations r \
     WHERE r.kind = 'node' AND r.subject = mesh_nodes.id \
     AND (r.lifted_at IS NULL OR r.revoked_at >= r.lifted_at))";

const COLUMNS: &str = "id, name, os, arch, cadencr_version, headless, capabilities, urls, \
     base_url, fingerprint, outbound_token, advert_version, last_seen_at, last_error";

impl TryFrom<Row> for PeerRow {
    type Error = AppError;

    fn try_from(row: Row) -> Result<Self, AppError> {
        let unreadable = |what: &str, error: serde_json::Error| {
            AppError::internal(format!("machine {} has unreadable {what}: {error}", row.id))
        };
        let capabilities =
            super::repository::decode_capabilities(&row.id, row.capabilities.as_deref())?;
        let urls = match row.urls.as_deref() {
            Some(json) => serde_json::from_str(json).map_err(|e| unreadable("URLs", e))?,
            None => Vec::new(),
        };
        Ok(Self {
            capabilities,
            urls,
            id: row.id,
            name: row.name,
            os: row.os,
            arch: row.arch,
            cadencr_version: row.cadencr_version,
            headless: row.headless,
            base_url: row.base_url,
            fingerprint: row.fingerprint,
            outbound_token: row.outbound_token,
            advert_version: row.advert_version,
            last_seen_at: row.last_seen_at,
            last_error: row.last_error,
        })
    }
}

/// Every paired peer still in the mesh, by name.
pub async fn list(pool: &SqlitePool) -> Result<Vec<PeerRow>, AppError> {
    let sql = format!(
        "SELECT {COLUMNS} FROM mesh_nodes WHERE is_self = 0 AND {NOT_REVOKED} \
         ORDER BY name COLLATE NOCASE, id"
    );
    sqlx::query_as::<_, Row>(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(PeerRow::try_from)
        .collect()
}

pub async fn get(pool: &SqlitePool, id: &str) -> Result<Option<PeerRow>, AppError> {
    let sql =
        format!("SELECT {COLUMNS} FROM mesh_nodes WHERE is_self = 0 AND id = ? AND {NOT_REVOKED}");
    sqlx::query_as::<_, Row>(sqlx::AssertSqlSafe(sql))
        .bind(id)
        .fetch_optional(pool)
        .await?
        .map(PeerRow::try_from)
        .transpose()
}

/// Store what `advert` says about a peer. A description from the peer itself
/// (`direct`) always applies; one relayed by a third machine applies only if
/// it is newer than the one held. Never touches this machine's own row.
/// Returns whether the stored description changed.
pub async fn merge_advert(
    pool: &SqlitePool,
    advert: &NodeAdvert,
    direct: bool,
) -> Result<bool, AppError> {
    let capabilities = advert
        .capabilities
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|error| AppError::internal(format!("cannot serialize capabilities: {error}")))?;
    let urls = serde_json::to_string(&advert.urls)
        .map_err(|error| AppError::internal(format!("cannot serialize URLs: {error}")))?;
    let result = sqlx::query(
        "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, headless, is_self, \
             capabilities, urls, fingerprint, advert_version) \
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?) \
         ON CONFLICT(id) DO UPDATE SET \
             name = excluded.name, os = excluded.os, arch = excluded.arch, \
             cadencr_version = excluded.cadencr_version, headless = excluded.headless, \
             capabilities = excluded.capabilities, urls = excluded.urls, \
             fingerprint = coalesce(excluded.fingerprint, fingerprint), \
             advert_version = excluded.advert_version, updated_at = datetime('now') \
         WHERE is_self = 0 AND (? OR advert_version IS NULL OR excluded.advert_version > advert_version) \
             AND (name, os, arch, cadencr_version, headless, coalesce(capabilities, ''), \
                  coalesce(urls, ''), coalesce(fingerprint, ''), coalesce(advert_version, '')) \
             IS NOT (excluded.name, excluded.os, excluded.arch, excluded.cadencr_version, \
                  excluded.headless, coalesce(excluded.capabilities, ''), excluded.urls, \
                  coalesce(excluded.fingerprint, fingerprint, ''), excluded.advert_version)",
    )
    .bind(&advert.id)
    .bind(&advert.name)
    .bind(&advert.os)
    .bind(&advert.arch)
    .bind(&advert.cadencr_version)
    .bind(advert.headless)
    .bind(capabilities)
    .bind(urls)
    .bind(advert.fingerprint.as_deref())
    .bind(&advert.version)
    .bind(direct)
    .execute(pool)
    .await?;
    Ok(result.rows_affected() > 0)
}

/// The peer was heard from now (it answered, or it called).
pub async fn touch_seen(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_nodes SET last_seen_at = datetime('now') WHERE id = ? AND is_self = 0",
    )
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// Another machine saw the peer at `seen_at` (SQLite `datetime` form); keep
/// the latest, never later than now.
pub async fn merge_seen(pool: &SqlitePool, id: &str, seen_at: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_nodes SET last_seen_at = min(datetime(?), datetime('now')) \
         WHERE id = ? AND is_self = 0 AND datetime(?) IS NOT NULL \
           AND (last_seen_at IS NULL OR datetime(?) > last_seen_at)",
    )
    .bind(seen_at)
    .bind(id)
    .bind(seen_at)
    .bind(seen_at)
    .execute(pool)
    .await?;
    Ok(())
}

/// Store (or clear) the sealed token to call the peer.
pub async fn set_outbound_token(
    pool: &SqlitePool,
    id: &str,
    sealed: Option<&str>,
) -> Result<(), AppError> {
    sqlx::query("UPDATE mesh_nodes SET outbound_token = ?, updated_at = datetime('now') WHERE id = ? AND is_self = 0")
        .bind(sealed)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn mark_paired(pool: &SqlitePool, id: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE mesh_nodes SET paired_at = datetime('now') WHERE id = ? AND is_self = 0")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

/// Outcome of the last call to the peer: the URL that answered, or why none did.
pub async fn record_call(
    pool: &SqlitePool,
    id: &str,
    outcome: Result<&str, &str>,
) -> Result<(), AppError> {
    match outcome {
        Ok(url) => sqlx::query(
            "UPDATE mesh_nodes SET base_url = ?, last_error = NULL, last_seen_at = datetime('now') \
             WHERE id = ? AND is_self = 0",
        )
        .bind(url),
        Err(error) => sqlx::query("UPDATE mesh_nodes SET last_error = ? WHERE id = ? AND is_self = 0").bind(error),
    }
    .bind(id)
    .execute(pool)
    .await?;
    Ok(())
}

/// This machine's own reachability, kept on its row; a change bumps its
/// `updated_at` (its advert version) so peers take the new URLs.
pub async fn set_self_reachability(
    pool: &SqlitePool,
    self_id: &str,
    urls: &[String],
    fingerprint: Option<&str>,
) -> Result<(), AppError> {
    let urls = serde_json::to_string(urls)
        .map_err(|error| AppError::internal(format!("cannot serialize URLs: {error}")))?;
    sqlx::query(
        "UPDATE mesh_nodes SET urls = ?, fingerprint = ?, updated_at = datetime('now') \
         WHERE id = ? AND is_self = 1 \
           AND (coalesce(urls, ''), coalesce(fingerprint, '')) IS NOT (?, coalesce(?, ''))",
    )
    .bind(&urls)
    .bind(fingerprint)
    .bind(self_id)
    .bind(&urls)
    .bind(fingerprint)
    .execute(pool)
    .await?;
    Ok(())
}

/// What this machine advertises about itself: its row plus reachability.
pub async fn self_reachability(
    pool: &SqlitePool,
    self_id: &str,
) -> Result<(Vec<String>, Option<String>), AppError> {
    let row: Option<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT urls, fingerprint FROM mesh_nodes WHERE id = ? AND is_self = 1")
            .bind(self_id)
            .fetch_optional(pool)
            .await?;
    let (urls, fingerprint) = row.unwrap_or((None, None));
    let urls = match urls.as_deref() {
        Some(json) => serde_json::from_str(json).map_err(|error| {
            AppError::internal(format!("this machine's URLs are unreadable: {error}"))
        })?,
        None => Vec::new(),
    };
    Ok((urls, fingerprint))
}

#[cfg(test)]
mod tests {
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
    async fn an_advert_never_rewrites_this_machine_and_seen_times_only_move_forward() {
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
        merge_advert(&pool, &advert("p", "Box", "v"), false)
            .await
            .unwrap();
        merge_seen(&pool, "p", "2026-12-11 10:00:00").await.unwrap();
        merge_seen(&pool, "p", "2026-12-11 09:00:00").await.unwrap();
        merge_seen(&pool, "p", "not a date").await.unwrap();
        assert_eq!(
            get(&pool, "p")
                .await
                .unwrap()
                .unwrap()
                .last_seen_at
                .as_deref(),
            Some("2026-12-11 10:00:00")
        );
        merge_seen(&pool, "p", "2999-01-01 00:00:00").await.unwrap();
        let capped = get(&pool, "p")
            .await
            .unwrap()
            .unwrap()
            .last_seen_at
            .unwrap();
        assert!(capped.as_str() < "2999", "{capped}");
    }

    #[tokio::test]
    async fn the_last_working_url_is_tried_first() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let mut two = advert("p", "Box", "v");
        two.urls.push("https://box.ts.net".into());
        merge_advert(&pool, &two, true).await.unwrap();
        record_call(&pool, "p", Ok("https://box.ts.net"))
            .await
            .unwrap();
        let row = get(&pool, "p").await.unwrap().unwrap();
        assert_eq!(
            row.candidate_urls(),
            ["https://box.ts.net", "https://10.0.0.2:5006"]
        );
        assert!(row.last_seen_at.is_some());
        record_call(&pool, "p", Err("offline")).await.unwrap();
        assert_eq!(
            get(&pool, "p")
                .await
                .unwrap()
                .unwrap()
                .last_error
                .as_deref(),
            Some("offline")
        );
    }
}
