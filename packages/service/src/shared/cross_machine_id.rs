//! Ids that name the same conversation or session on every CadencR machine.
//!
//! Rows keep their INTEGER ids, which only mean something in one database;
//! `features.uuid` and `agent_sessions.uuid` are the identity peers exchange.
//! Every insert sets one (a delegating machine passes its own instead); the
//! database fills any insert that left it out and refuses to change one.

/// A fresh random (version 4) UUID, lowercase and hyphenated.
pub fn new_uuid() -> String {
    uuid::Uuid::new_v4().hyphenated().to_string()
}

/// Whether `id` is a UUID spelled the way [`new_uuid`] spells one (lowercase,
/// hyphenated). Ids are compared as text, so another spelling of a known id
/// must not pass for a different one.
pub fn is_canonical_uuid(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id)
}

/// `value` as [`is_canonical_uuid`] requires it, else a 400 naming `field`.
pub fn require_canonical_uuid(value: &str, field: &str) -> Result<(), crate::error::AppError> {
    if is_canonical_uuid(value) {
        Ok(())
    } else {
        Err(crate::error::AppError::BadRequest(format!(
            "{field} must be a lowercase, hyphenated UUID"
        )))
    }
}

/// A UUID a client chose (any spelling), in the canonical form [`new_uuid`]
/// gives, else a 400 naming `field`.
pub fn canonical_client_uuid(raw: &str, field: &str) -> Result<String, crate::error::AppError> {
    uuid::Uuid::parse_str(raw.trim())
        .map(|parsed| parsed.hyphenated().to_string())
        .map_err(|_| crate::error::AppError::BadRequest(format!("{field} must be a UUID")))
}

/// The cross-machine id of session row `session_id`.
pub async fn session_uuid(
    pool: &sqlx::SqlitePool,
    session_id: i64,
) -> Result<String, crate::error::AppError> {
    sqlx::query_scalar("SELECT uuid FROM agent_sessions WHERE id = ?")
        .bind(session_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| crate::error::AppError::NotFound(format!("session {session_id} not found")))
}

/// `(session_id, feature_id)` of the session `session_uuid` names on this
/// machine: a 400 for a malformed uuid, a 404 `SESSION_NOT_FOUND` for an
/// unknown one.
pub async fn session_by_uuid(
    pool: &sqlx::SqlitePool,
    session_uuid: &str,
) -> Result<(i64, i64), crate::error::AppError> {
    require_canonical_uuid(session_uuid, "session_uuid")?;
    sqlx::query_as("SELECT id, feature_id FROM agent_sessions WHERE uuid = ?")
        .bind(session_uuid)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| session_not_found(session_uuid))
}

/// The 404 for a session uuid this machine does not know.
pub fn session_not_found(session_uuid: &str) -> crate::error::AppError {
    crate::error::AppError::coded(
        axum::http::StatusCode::NOT_FOUND,
        "SESSION_NOT_FOUND",
        format!("No conversation on this machine has uuid {session_uuid}"),
    )
}

/// The cross-machine id of conversation (feature) row `feature_id`.
pub async fn feature_uuid(
    pool: &sqlx::SqlitePool,
    feature_id: i64,
) -> Result<String, crate::error::AppError> {
    sqlx::query_scalar("SELECT uuid FROM features WHERE id = ?")
        .bind(feature_id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| {
            crate::error::AppError::NotFound(format!("conversation {feature_id} not found"))
        })
}

/// The row id of the conversation (feature) `uuid` (canonical) names on this
/// machine: a link from another machine's transcript opens it by that id.
pub async fn feature_by_uuid(
    pool: &sqlx::SqlitePool,
    uuid: &str,
) -> Result<i64, crate::error::AppError> {
    sqlx::query_scalar("SELECT id FROM features WHERE uuid = ?")
        .bind(uuid)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| {
            crate::error::AppError::coded(
                axum::http::StatusCode::NOT_FOUND,
                "FEATURE_UUID_UNKNOWN",
                format!("No conversation on this machine has uuid {uuid}"),
            )
        })
}

#[cfg(test)]
mod tests {
    #[test]
    fn ids_are_lowercase_v4_and_fresh() {
        let id = super::new_uuid();
        let parsed = uuid::Uuid::parse_str(&id).unwrap();
        assert_eq!(parsed.get_version_num(), 4);
        assert_eq!(id, id.to_lowercase());
        assert_ne!(id, super::new_uuid());
    }

    #[test]
    fn only_the_lowercase_hyphenated_spelling_is_canonical() {
        let id = super::new_uuid();
        assert!(super::is_canonical_uuid(&id));
        assert!(!super::is_canonical_uuid(&id.to_uppercase()));
        assert!(!super::is_canonical_uuid(&id.replace('-', "")));
        assert!(!super::is_canonical_uuid(&format!("{{{id}}}")));
        assert!(!super::is_canonical_uuid("not-a-uuid"));
    }
}
