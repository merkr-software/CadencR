//! Other machines' keys, pinned to their machine id
//! (`mesh_nodes.identity_key`).
//!
//! A key is learned from the first advert that names it: the pairing (the
//! code and the answer) or the machine's own sync. A relay (an introduction,
//! a peer list) may name it only for a machine this one knows through relays
//! alone: once this machine has a link of its own with a machine (paired,
//! a token to call it or minted for it, an endpoint it stated itself), only
//! that machine pins its key. It is never replaced while the machine stays
//! paired: a machine that presents another key (its own sync, pairing again,
//! an introduction) is refused with `409 MESH_IDENTITY_KEY_CHANGED` and the
//! attempt logged and audited (once per process); a relay naming another key is
//! ignored. Unpairing forgets it, so pairing again binds the new one.

use axum::http::StatusCode;
use sqlx::SqlitePool;

use super::machine_key::is_public_key;
use crate::domain::mesh::state::MeshState;
use crate::domain::remote::repo as remote_repo;
use crate::error::AppError;

pub const KEY_CHANGED: &str = "MESH_IDENTITY_KEY_CHANGED";

/// The key this machine holds for `node_id`.
pub async fn held(pool: &SqlitePool, node_id: &str) -> Result<Option<String>, AppError> {
    let key: Option<Option<String>> =
        sqlx::query_scalar("SELECT identity_key FROM mesh_nodes WHERE id = ? AND is_self = 0")
            .bind(node_id)
            .fetch_optional(pool)
            .await?;
    Ok(key.flatten())
}

/// Refuse `presented` as the key of `node_id` when it is malformed or this
/// machine holds another one; `via` names the attempt in the audit. No key
/// (a CadencR that predates them) is not a change.
pub async fn check(
    state: &MeshState,
    node_id: &str,
    presented: Option<&str>,
    via: &str,
) -> Result<(), AppError> {
    let Some(presented) = presented else {
        return Ok(());
    };
    if !is_public_key(presented) {
        return Err(AppError::coded(
            StatusCode::BAD_REQUEST,
            "MESH_IDENTITY_KEY_INVALID",
            "The machine key is malformed",
        ));
    }
    match held(&state.read_pool, node_id).await? {
        Some(held) if held != presented => {
            let detail = format!("{node_id} via {via}");
            let refusal = format!("key:{detail}:{presented}");
            if state.node.net().first_report(refusal) {
                tracing::warn!(machine = %node_id, %via, "refused a machine presenting another key");
                remote_repo::record_audit(
                    &state.write_pool,
                    "mesh_identity_key_refused",
                    None,
                    Some(&detail),
                )
                .await?;
            }
            Err(key_changed())
        }
        _ => Ok(()),
    }
}

pub fn key_changed() -> AppError {
    AppError::coded(
        StatusCode::CONFLICT,
        KEY_CHANGED,
        "This machine presents another key than the one it was paired with: unpair it, then \
         pair it again",
    )
}

/// Pin `presented` to `node_id` when no key is pinned yet: from the machine
/// itself (`direct`), or from a relay while this machine has no link of its
/// own with it. A malformed key (from a relay: a direct one went through
/// [`check`]) is left out.
pub async fn learn(
    pool: &SqlitePool,
    node_id: &str,
    presented: Option<&str>,
    direct: bool,
) -> Result<(), AppError> {
    let Some(presented) = presented.filter(|key| is_public_key(key)) else {
        return Ok(());
    };
    sqlx::query(
        "UPDATE mesh_nodes SET identity_key = ?1 \
         WHERE id = ?2 AND is_self = 0 AND identity_key IS NULL \
           AND (?3 OR NOT (paired_at IS NOT NULL OR outbound_token IS NOT NULL \
                OR endpoint_from_self = 1 \
                OR EXISTS (SELECT 1 FROM mesh_node_tokens t \
                           WHERE t.node_id = ?2 AND t.revoked_at IS NULL)))",
    )
    .bind(presented)
    .bind(node_id)
    .bind(direct)
    .execute(pool)
    .await?;
    Ok(())
}

/// Forget the key of an unpaired machine: pairing again binds its new one.
pub async fn forget(pool: &SqlitePool, node_id: &str) -> Result<(), AppError> {
    sqlx::query("UPDATE mesh_nodes SET identity_key = NULL WHERE id = ? AND is_self = 0")
        .bind(node_id)
        .execute(pool)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::machine_key::test_public_key;
    use crate::domain::mesh::state::MeshContext;
    use crate::shared::test_tracing::capture_warnings;

    const NODE: &str = "0b7d5c2e-6f1a-4c3b-9d8e-1a2b3c4d5e6f";

    async fn state_with_node() -> MeshContext {
        let state = MeshContext::quiet(crate::shared::test_query_plan::migrated_pool().await);
        sqlx::query(
            "INSERT INTO mesh_nodes (id, name, os, arch, cadencr_version, headless, is_self) \
             VALUES (?, 'n', 'linux', 'x86_64', '1', 1, 0)",
        )
        .bind(NODE)
        .execute(&state.write_pool)
        .await
        .unwrap();
        state
    }

    /// The first key named is kept; another one is refused and audited
    /// once, none at all is not a change; unpairing forgets it.
    #[tokio::test]
    async fn a_pinned_key_is_never_replaced_until_the_machine_is_unpaired() {
        let state = state_with_node().await;
        let (first, second) = (test_public_key(), test_public_key());
        check(&state, NODE, Some(&first), "sync").await.unwrap();
        learn(&state.write_pool, NODE, Some("malformed"), true)
            .await
            .unwrap();
        assert_eq!(held(&state.read_pool, NODE).await.unwrap(), None);
        learn(&state.write_pool, NODE, Some(&first), true)
            .await
            .unwrap();
        learn(&state.write_pool, NODE, Some(&second), true)
            .await
            .unwrap();
        assert_eq!(
            held(&state.read_pool, NODE).await.unwrap(),
            Some(first.clone())
        );

        check(&state, NODE, Some(&first), "sync").await.unwrap();
        check(&state, NODE, None, "sync").await.unwrap();
        let (_guard, warnings) = capture_warnings();
        for _ in 0..3 {
            let refused = check(&state, NODE, Some(&second), "sync")
                .await
                .unwrap_err();
            assert_eq!(refused.code(), KEY_CHANGED);
        }
        let warned = warnings().matches("presenting another key").count();
        assert_eq!(
            warned,
            1,
            "a refusal that repeats warns once: {}",
            warnings()
        );
        let malformed = check(&state, NODE, Some("x"), "sync").await.unwrap_err();
        assert_eq!(malformed.code(), "MESH_IDENTITY_KEY_INVALID");
        let audit = remote_repo::recent_audit(&state.read_pool, 10)
            .await
            .unwrap();
        let refusals = audit
            .iter()
            .filter(|entry| entry.event == "mesh_identity_key_refused")
            .count();
        assert_eq!(refusals, 1, "a refusal that repeats is audited once");

        forget(&state.write_pool, NODE).await.unwrap();
        learn(&state.write_pool, NODE, Some(&second), true)
            .await
            .unwrap();
        assert_eq!(held(&state.read_pool, NODE).await.unwrap(), Some(second));
    }

    /// A relay names the key of a machine known through relays alone; once
    /// this machine has a link of its own with it, only that machine does.
    #[tokio::test]
    async fn a_relay_never_pins_the_key_of_a_machine_linked_here() {
        let state = state_with_node().await;
        let relayed = test_public_key();
        crate::domain::mesh::peers::mark_paired(&state.write_pool, NODE)
            .await
            .unwrap();
        learn(&state.write_pool, NODE, Some(&relayed), false)
            .await
            .unwrap();
        assert_eq!(held(&state.read_pool, NODE).await.unwrap(), None);
        learn(&state.write_pool, NODE, Some(&relayed), true)
            .await
            .unwrap();
        assert_eq!(held(&state.read_pool, NODE).await.unwrap(), Some(relayed));

        forget(&state.write_pool, NODE).await.unwrap();
        sqlx::query("UPDATE mesh_nodes SET paired_at = NULL WHERE id = ?")
            .bind(NODE)
            .execute(&state.write_pool)
            .await
            .unwrap();
        let other = test_public_key();
        learn(&state.write_pool, NODE, Some(&other), false)
            .await
            .unwrap();
        assert_eq!(held(&state.read_pool, NODE).await.unwrap(), Some(other));
    }
}
