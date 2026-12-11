//! `mesh_nodes`: this machine's row and, from pairing on, its peers'.

use sqlx::SqlitePool;

use super::models::{NodeCapabilities, NodeInfo};
use crate::error::AppError;

/// Identity fields of one machine, written together. Capabilities are written
/// on their own ([`set_capabilities`]): a peer's hello and its probe results
/// arrive separately.
#[derive(Debug, Clone, bon::Builder)]
pub struct NodeUpsert {
    #[builder(into)]
    pub id: String,
    #[builder(into)]
    pub name: String,
    #[builder(into)]
    pub os: String,
    #[builder(into)]
    pub arch: String,
    #[builder(into)]
    pub cadencr_version: String,
    pub headless: bool,
    pub is_self: bool,
    /// A peer's API address; must be `None` for this machine.
    pub base_url: Option<String>,
}

#[derive(sqlx::FromRow)]
struct NodeRow {
    id: String,
    name: String,
    os: String,
    arch: String,
    cadencr_version: String,
    headless: bool,
    is_self: bool,
    base_url: Option<String>,
    capabilities: Option<String>,
    last_seen_at: Option<String>,
    created_at: String,
    updated_at: String,
}

const NODE_COLUMNS: &str = "id, name, os, arch, cadencr_version, headless, is_self, base_url, \
                            capabilities, last_seen_at, created_at, updated_at";

/// The `mesh_nodes.capabilities` column of machine `id`.
pub(super) fn decode_capabilities(
    id: &str,
    json: Option<&str>,
) -> Result<Option<NodeCapabilities>, AppError> {
    json.map(serde_json::from_str::<NodeCapabilities>)
        .transpose()
        .map_err(|error| {
            AppError::internal(format!("machine {id} has unreadable capabilities: {error}"))
        })
}

impl TryFrom<NodeRow> for NodeInfo {
    type Error = AppError;

    fn try_from(row: NodeRow) -> Result<Self, AppError> {
        let capabilities = decode_capabilities(&row.id, row.capabilities.as_deref())?;
        Ok(Self {
            id: row.id,
            name: row.name,
            os: row.os,
            arch: row.arch,
            cadencr_version: row.cadencr_version,
            headless: row.headless,
            is_self: row.is_self,
            base_url: row.base_url,
            capabilities,
            last_seen_at: row.last_seen_at,
            created_at: row.created_at,
            updated_at: row.updated_at,
        })
    }
}

/// Insert or refresh a machine and mark it seen now. Marking one as this
/// machine demotes any other self row to a peer: the database was copied from
/// the machine that row describes.
pub async fn upsert_node(pool: &SqlitePool, node: &NodeUpsert) -> Result<(), AppError> {
    if node.is_self && node.base_url.is_some() {
        return Err(AppError::BadRequest(
            "this machine's row cannot have a base URL".into(),
        ));
    }
    let mut tx = pool.begin().await?;
    if node.is_self {
        sqlx::query("UPDATE mesh_nodes SET is_self = 0 WHERE is_self = 1 AND id != ?")
            .bind(&node.id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query(
        "INSERT INTO mesh_nodes \
             (id, name, os, arch, cadencr_version, headless, is_self, base_url, last_seen_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) \
         ON CONFLICT(id) DO UPDATE SET \
             name = excluded.name, os = excluded.os, arch = excluded.arch, \
             cadencr_version = excluded.cadencr_version, headless = excluded.headless, \
             is_self = excluded.is_self, base_url = excluded.base_url, \
             last_seen_at = excluded.last_seen_at, updated_at = datetime('now')",
    )
    .bind(&node.id)
    .bind(&node.name)
    .bind(&node.os)
    .bind(&node.arch)
    .bind(&node.cadencr_version)
    .bind(node.headless)
    .bind(node.is_self)
    .bind(node.base_url.as_deref())
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn set_name(pool: &SqlitePool, id: &str, name: &str) -> Result<(), AppError> {
    let updated =
        sqlx::query("UPDATE mesh_nodes SET name = ?, updated_at = datetime('now') WHERE id = ?")
            .bind(name)
            .bind(id)
            .execute(pool)
            .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("machine {id} not found")));
    }
    Ok(())
}

pub async fn set_capabilities(
    pool: &SqlitePool,
    id: &str,
    capabilities: &NodeCapabilities,
) -> Result<(), AppError> {
    let json = serde_json::to_string(capabilities)
        .map_err(|error| AppError::internal(format!("cannot serialize capabilities: {error}")))?;
    let updated = sqlx::query(
        "UPDATE mesh_nodes SET capabilities = ?, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(json)
    .bind(id)
    .execute(pool)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::NotFound(format!("machine {id} not found")));
    }
    Ok(())
}

pub async fn get_node(pool: &SqlitePool, id: &str) -> Result<Option<NodeInfo>, AppError> {
    let sql = format!("SELECT {NODE_COLUMNS} FROM mesh_nodes WHERE id = ?");
    sqlx::query_as::<_, NodeRow>(sqlx::AssertSqlSafe(sql))
        .bind(id)
        .fetch_optional(pool)
        .await?
        .map(NodeInfo::try_from)
        .transpose()
}

/// Every known machine: this one first, then peers by name.
pub async fn list_nodes(pool: &SqlitePool) -> Result<Vec<NodeInfo>, AppError> {
    let sql = format!(
        "SELECT {NODE_COLUMNS} FROM mesh_nodes ORDER BY is_self DESC, name COLLATE NOCASE, id"
    );
    sqlx::query_as::<_, NodeRow>(sqlx::AssertSqlSafe(sql))
        .fetch_all(pool)
        .await?
        .into_iter()
        .map(NodeInfo::try_from)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::models::GitCapability;

    async fn pool() -> SqlitePool {
        crate::shared::test_query_plan::migrated_pool().await
    }

    fn node(id: &str, name: &str, is_self: bool, base_url: Option<&str>) -> NodeUpsert {
        NodeUpsert::builder()
            .id(id)
            .name(name)
            .os("linux")
            .arch("x86_64")
            .cadencr_version("0.17.0")
            .headless(!is_self)
            .is_self(is_self)
            .maybe_base_url(base_url.map(str::to_string))
            .build()
    }

    #[tokio::test]
    async fn self_and_peer_rows_round_trip() {
        let pool = pool().await;
        upsert_node(&pool, &node("self", "Studio", true, None))
            .await
            .unwrap();
        upsert_node(
            &pool,
            &node("peer", "build box", false, Some("https://10.0.0.2:5006")),
        )
        .await
        .unwrap();

        let nodes = list_nodes(&pool).await.unwrap();
        let ids: Vec<_> = nodes.iter().map(|node| node.id.as_str()).collect();
        assert_eq!(ids, ["self", "peer"]);
        assert!(nodes[0].is_self && nodes[0].base_url.is_none());
        assert_eq!(nodes[1].base_url.as_deref(), Some("https://10.0.0.2:5006"));
        assert!(nodes[1].headless);
        assert!(nodes.iter().all(|node| node.capabilities.is_none()));
    }

    #[tokio::test]
    async fn a_new_self_identity_demotes_the_old_one_to_a_peer() {
        let pool = pool().await;
        upsert_node(&pool, &node("copied-from", "Laptop", true, None))
            .await
            .unwrap();
        upsert_node(&pool, &node("this-one", "Desktop", true, None))
            .await
            .unwrap();
        let old = get_node(&pool, "copied-from").await.unwrap().unwrap();
        assert!(!old.is_self);
        assert!(get_node(&pool, "this-one").await.unwrap().unwrap().is_self);
    }

    #[tokio::test]
    async fn this_machine_never_gets_a_base_url() {
        let pool = pool().await;
        let error = upsert_node(&pool, &node("self", "n", true, Some("https://x")))
            .await
            .unwrap_err();
        assert!(matches!(error, AppError::BadRequest(_)));
    }

    #[tokio::test]
    async fn capabilities_and_names_update_in_place() {
        let pool = pool().await;
        upsert_node(&pool, &node("self", "Studio", true, None))
            .await
            .unwrap();
        let capabilities = NodeCapabilities {
            providers: Vec::new(),
            git: GitCapability {
                available: true,
                version: Some("2.47.0".into()),
                detail: None,
            },
            can_execute: false,
            probed_at: "2026-12-11T10:00:00Z".into(),
        };
        set_capabilities(&pool, "self", &capabilities)
            .await
            .unwrap();
        set_name(&pool, "self", "Renamed").await.unwrap();
        // A later startup upsert keeps the probe results.
        upsert_node(&pool, &node("self", "Renamed", true, None))
            .await
            .unwrap();
        let stored = get_node(&pool, "self").await.unwrap().unwrap();
        assert_eq!(stored.name, "Renamed");
        assert_eq!(stored.capabilities, Some(capabilities));
        assert!(matches!(
            set_name(&pool, "missing", "x").await.unwrap_err(),
            AppError::NotFound(_)
        ));
    }
}
