//! Node tokens this machine mints for peers to call it: 256-bit randoms
//! stored as `hex(sha256(pepper || raw))`, like device tokens, in their own
//! table. A peer keeps its two most recent tokens: a new one replaces the
//! oldest, so a pairing or introduction whose answer was lost, or two minted
//! at once, never cuts a link that works. Unpairing revokes them all.

use sqlx::SqlitePool;

use super::scopes::NodeScope;
use crate::domain::remote::tokens::{hash_token, mint_raw_token};
use crate::error::AppError;
use crate::shared::security::constant_time_str_eq;

/// A verified node token: the peer it was minted for and what it may do.
/// Injected as a request extension by the remote auth middleware.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NodeAuth {
    pub node_id: String,
    pub scopes: Vec<NodeScope>,
}

impl NodeAuth {
    pub fn allows(&self, scope: NodeScope) -> bool {
        self.scopes.contains(&scope)
    }
}

/// How many live tokens a peer keeps: the newest and the one before it.
const LIVE_TOKENS_PER_NODE: i64 = 2;

/// Mint a token for `node_id` with `scopes`; tokens older than the
/// previous one are revoked.
pub async fn mint(
    pool: &SqlitePool,
    pepper: &[u8],
    node_id: &str,
    scopes: &[NodeScope],
) -> Result<String, AppError> {
    let raw = mint_pending(pool, pepper, node_id, scopes).await?;
    trim(pool, node_id).await?;
    Ok(raw)
}

/// Mint a token for `node_id` and revoke nothing yet: a pairing that may not
/// reach the peer must not retire the token the peer uses. [`trim`] once the
/// peer confirmed; [`revoke_raw`] if it refused.
pub async fn mint_pending(
    pool: &SqlitePool,
    pepper: &[u8],
    node_id: &str,
    scopes: &[NodeScope],
) -> Result<String, AppError> {
    insert(pool, pepper, node_id, scopes, None).await
}

/// [`mint`] for a machine another one introduced (`POST /api/mesh/introduce`):
/// the introducer saw the token, so it is revoked with the introducer's
/// unpairing ([`revoke_introduced_by`]).
pub async fn mint_introduced(
    pool: &SqlitePool,
    pepper: &[u8],
    node_id: &str,
    scopes: &[NodeScope],
    introducer: &str,
) -> Result<String, AppError> {
    let raw = insert(pool, pepper, node_id, scopes, Some(introducer)).await?;
    trim(pool, node_id).await?;
    Ok(raw)
}

async fn insert(
    pool: &SqlitePool,
    pepper: &[u8],
    node_id: &str,
    scopes: &[NodeScope],
    introduced_by: Option<&str>,
) -> Result<String, AppError> {
    let raw = mint_raw_token();
    let scopes = serde_json::to_string(scopes)
        .map_err(|error| AppError::internal(format!("cannot serialize scopes: {error}")))?;
    sqlx::query(
        "INSERT INTO mesh_node_tokens (node_id, token_hash, scopes, introduced_by) \
         VALUES (?, ?, ?, ?)",
    )
    .bind(node_id)
    .bind(hash_token(pepper, &raw))
    .bind(scopes)
    .bind(introduced_by)
    .execute(pool)
    .await?;
    Ok(raw)
}

/// Revoke every live token of `node_id` but the two latest.
pub async fn trim(pool: &SqlitePool, node_id: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_node_tokens SET revoked_at = datetime('now') \
         WHERE node_id = ? AND revoked_at IS NULL AND id NOT IN ( \
             SELECT id FROM mesh_node_tokens WHERE node_id = ? AND revoked_at IS NULL \
             ORDER BY id DESC LIMIT ?)",
    )
    .bind(node_id)
    .bind(node_id)
    .bind(LIVE_TOKENS_PER_NODE)
    .execute(pool)
    .await?;
    Ok(())
}

/// Revoke one token by its raw value (a pairing that failed after minting).
pub async fn revoke_raw(pool: &SqlitePool, pepper: &[u8], raw: &str) -> Result<(), AppError> {
    sqlx::query(
        "UPDATE mesh_node_tokens SET revoked_at = datetime('now') \
         WHERE token_hash = ? AND revoked_at IS NULL",
    )
    .bind(hash_token(pepper, raw))
    .execute(pool)
    .await?;
    Ok(())
}

/// Revoke every token of `node_id` (the machine was unpaired).
pub async fn revoke_for_node(pool: &SqlitePool, node_id: &str) -> Result<u64, AppError> {
    let result = sqlx::query(
        "UPDATE mesh_node_tokens SET revoked_at = datetime('now') \
         WHERE node_id = ? AND revoked_at IS NULL",
    )
    .bind(node_id)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/// Revoke every token `introducer` obtained for other machines (it was
/// unpaired: what it was handed must not outlive it).
pub async fn revoke_introduced_by(pool: &SqlitePool, introducer: &str) -> Result<u64, AppError> {
    let result = sqlx::query(
        "UPDATE mesh_node_tokens SET revoked_at = datetime('now') \
         WHERE introduced_by = ? AND revoked_at IS NULL",
    )
    .bind(introducer)
    .execute(pool)
    .await?;
    Ok(result.rows_affected())
}

/// The active token matching `presented`, or `None`. Unknown scope names in
/// a row (written by a newer version) are dropped, never widened.
pub async fn verify(
    pool: &SqlitePool,
    pepper: &[u8],
    presented: &str,
) -> Result<Option<NodeAuth>, AppError> {
    let hash = hash_token(pepper, presented);
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT node_id, token_hash, scopes FROM mesh_node_tokens \
         WHERE token_hash = ? AND revoked_at IS NULL",
    )
    .bind(&hash)
    .fetch_optional(pool)
    .await?;
    let Some((node_id, stored, scopes)) = row else {
        return Ok(None);
    };
    if !constant_time_str_eq(&stored, &hash) {
        return Ok(None);
    }
    let names: Vec<serde_json::Value> = serde_json::from_str(&scopes)
        .map_err(|error| AppError::internal(format!("node token scopes unreadable: {error}")))?;
    let scopes = names
        .into_iter()
        .filter_map(|name| serde_json::from_value(name).ok())
        .collect();
    Ok(Some(NodeAuth { node_id, scopes }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::scopes::MACHINE_SCOPES;

    const PEPPER: &[u8] = b"node-token-pepper";

    #[tokio::test]
    async fn a_peer_keeps_its_two_latest_tokens_until_unpaired() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let first = mint(&pool, PEPPER, "node-a", &MACHINE_SCOPES)
            .await
            .unwrap();
        let auth = verify(&pool, PEPPER, &first).await.unwrap().unwrap();
        assert_eq!(auth.node_id, "node-a");
        assert!(auth.allows(NodeScope::DevicesProvision));
        assert!(verify(&pool, b"other-pepper", &first)
            .await
            .unwrap()
            .is_none());

        // A second token (a pairing whose answer was lost) keeps the first.
        let second = mint(&pool, PEPPER, "node-a", &[NodeScope::MeshSync])
            .await
            .unwrap();
        assert!(verify(&pool, PEPPER, &first).await.unwrap().is_some());
        let narrow = verify(&pool, PEPPER, &second).await.unwrap().unwrap();
        assert!(narrow.allows(NodeScope::MeshSync));
        assert!(!narrow.allows(NodeScope::SessionsSpawn));
        // A refused one is withdrawn without touching the others.
        let refused = mint(&pool, PEPPER, "node-a", &MACHINE_SCOPES)
            .await
            .unwrap();
        assert!(
            verify(&pool, PEPPER, &first).await.unwrap().is_none(),
            "oldest replaced"
        );
        revoke_raw(&pool, PEPPER, &refused).await.unwrap();
        assert!(verify(&pool, PEPPER, &second).await.unwrap().is_some());

        // A pairing attempt that may not have reached the peer revokes
        // nothing until the peer confirms.
        let attempts = [
            mint_pending(&pool, PEPPER, "node-a", &MACHINE_SCOPES)
                .await
                .unwrap(),
            mint_pending(&pool, PEPPER, "node-a", &MACHINE_SCOPES)
                .await
                .unwrap(),
        ];
        assert!(verify(&pool, PEPPER, &second).await.unwrap().is_some());
        trim(&pool, "node-a").await.unwrap();
        assert!(verify(&pool, PEPPER, &second).await.unwrap().is_none());
        assert!(verify(&pool, PEPPER, &attempts[1]).await.unwrap().is_some());

        let other = mint(&pool, PEPPER, "node-b", &MACHINE_SCOPES)
            .await
            .unwrap();
        assert_eq!(revoke_for_node(&pool, "node-a").await.unwrap(), 2);
        assert!(verify(&pool, PEPPER, &other).await.unwrap().is_some());
    }

    /// A token an introducer obtained for another machine dies with the
    /// introducer's unpairing; the machine's own tokens do not.
    #[tokio::test]
    async fn introduced_tokens_are_revoked_with_their_introducer() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        let own = mint(&pool, PEPPER, "node-c", &MACHINE_SCOPES)
            .await
            .unwrap();
        let introduced = mint_introduced(&pool, PEPPER, "node-c", &MACHINE_SCOPES, "node-x")
            .await
            .unwrap();
        assert_eq!(
            verify(&pool, PEPPER, &introduced)
                .await
                .unwrap()
                .unwrap()
                .node_id,
            "node-c"
        );
        assert_eq!(revoke_introduced_by(&pool, "node-x").await.unwrap(), 1);
        assert!(verify(&pool, PEPPER, &introduced).await.unwrap().is_none());
        assert!(verify(&pool, PEPPER, &own).await.unwrap().is_some());
    }

    #[tokio::test]
    async fn unknown_scopes_from_a_newer_version_grant_nothing() {
        let pool = crate::shared::test_query_plan::migrated_pool().await;
        sqlx::query(
            "INSERT INTO mesh_node_tokens (node_id, token_hash, scopes) \
             VALUES ('n', ?, '[\"admin.everything\",\"mesh.sync\"]')",
        )
        .bind(hash_token(PEPPER, "raw"))
        .execute(&pool)
        .await
        .unwrap();
        let auth = verify(&pool, PEPPER, "raw").await.unwrap().unwrap();
        assert_eq!(auth.scopes, vec![NodeScope::MeshSync]);
    }
}
