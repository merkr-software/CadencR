//! `origin` settings: an origin the user names (their own site), which the
//! plugin may then reach (`docs/CUSTOM_TABS.md` §11.4).
//!
//! The manifest cannot list it, so the consent recorded at installation only
//! says that the plugin will ask for one. Each new value is agreed to on its
//! own, when it is saved, and stored with that agreement. The secrets bound to
//! the previous one are forgotten: they belong to the server they were created
//! for. Each secret is stored with the origin it was entered for, so a manifest
//! that names another one later cannot redirect it either.

use axum::http::StatusCode;
use cadencr_plugin_core::tab::{TabConfigField, TabConfigFieldType, TabManifest};
use serde_json::json;

use super::settings::{Settings, Values};
use crate::error::AppError;

/// Refuse a new origin the user did not acknowledge, and return the secrets
/// to forget because the origin they were bound to changes in this save.
pub(super) fn check_changes<'a>(
    manifest: &'a TabManifest,
    before: &Settings<'_>,
    values: &Values,
    acknowledged: &[String],
) -> Result<Vec<&'a str>, AppError> {
    let mut changed = Vec::new();
    for field in manifest.origin_fields() {
        let Some(value) = values.get(&field.key) else {
            continue;
        };
        if value.is_string() && before.agreed_origin(field) == value.as_str() {
            continue;
        }
        if let Some(origin) = value.as_str() {
            if !acknowledged.iter().any(|known| known == origin) {
                return Err(AppError::coded(
                    StatusCode::CONFLICT,
                    "PLUGIN_TAB_ORIGIN_UNACKNOWLEDGED",
                    format!("confirm that this plugin may contact {origin}"),
                )
                .with_public_details(json!({ "origin": origin })));
            }
        }
        changed.push(field.key.as_str());
    }
    Ok(manifest
        .configuration
        .iter()
        .filter(|field| field.field_type == TabConfigFieldType::Secret)
        .filter(|field| {
            field
                .origin
                .as_deref()
                .is_some_and(|origin| changed.contains(&origin))
        })
        .filter(|field| !values.contains_key(&field.key))
        .map(|field| field.key.as_str())
        .collect())
}

/// What the `origin` column records with a new value of `field` (see its
/// migration), once `values` are saved over `before`.
pub(super) fn saved_for(
    manifest: &TabManifest,
    before: &Settings<'_>,
    values: &Values,
    field: &TabConfigField,
) -> Option<String> {
    if field.field_type == TabConfigFieldType::Origin {
        return values.get(&field.key)?.as_str().map(str::to_string);
    }
    let bound = field.origin.as_deref()?;
    let Some(setting) = manifest.origin_fields().find(|field| field.key == bound) else {
        return Some(bound.to_string());
    };
    let origin = match values.get(bound) {
        Some(value) => value.as_str(),
        None => before.agreed_origin(setting),
    };
    Some(origin.unwrap_or_default().to_string())
}

#[cfg(test)]
mod tests {
    use sqlx::SqlitePool;

    use super::super::settings::OtherOrigin;
    use super::super::{read, write};
    use super::*;
    use crate::domain::plugin_tabs::test_support::{error_code, page_manifest, pool};

    const SITE: &str = "https://acme.example.com";
    const OTHER: &str = "https://other.example.com";

    fn values(site: &str) -> Values {
        Values::from([("site".into(), json!(site))])
    }

    fn token() -> Values {
        Values::from([("token".into(), json!("secret"))])
    }

    async fn save(
        pool: &SqlitePool,
        manifest: &TabManifest,
        values: &Values,
        agreed: &[&str],
    ) -> Result<(), AppError> {
        let agreed: Vec<String> = agreed.iter().map(|origin| origin.to_string()).collect();
        write(pool, "tickets", manifest, None, values, &agreed).await
    }

    async fn settings<'a>(pool: &SqlitePool, manifest: &'a TabManifest) -> Settings<'a> {
        Settings::load(pool, "tickets", manifest, None)
            .await
            .unwrap()
    }

    async fn form(pool: &SqlitePool, manifest: &TabManifest) -> Values {
        read(pool, "tickets", manifest, None).await.unwrap().global
    }

    /// `page_manifest` with its `token` bound to `origin`.
    fn token_bound_to(origin: Option<&str>) -> TabManifest {
        let mut manifest = page_manifest("tickets");
        for field in &mut manifest.configuration {
            if field.key == "token" {
                field.origin = origin.map(str::to_string);
            }
        }
        manifest
    }

    #[tokio::test]
    async fn a_new_origin_needs_the_users_agreement_each_time() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        let refused = save(&pool, &manifest, &values(SITE), &[])
            .await
            .unwrap_err();
        assert_eq!(error_code(&refused), "PLUGIN_TAB_ORIGIN_UNACKNOWLEDGED");
        assert_eq!(refused.public_details(), Some(&json!({ "origin": SITE })));
        assert!(settings(&pool, &manifest)
            .await
            .allowed_origins()
            .is_empty());
        save(&pool, &manifest, &values(SITE), &[SITE])
            .await
            .unwrap();
        // Saving the form again changes nothing, so it asks nothing.
        save(&pool, &manifest, &values(SITE), &[]).await.unwrap();
        assert_eq!(settings(&pool, &manifest).await.allowed_origins(), [SITE]);
        let refused = save(&pool, &manifest, &values(OTHER), &[SITE]).await;
        assert_eq!(
            error_code(&refused.unwrap_err()),
            "PLUGIN_TAB_ORIGIN_UNACKNOWLEDGED"
        );
    }

    #[tokio::test]
    async fn an_address_that_cannot_be_saved_is_never_agreed_to() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        for site in ["acme.example.com", "https://acme.example.com/", ""] {
            let refused = save(&pool, &manifest, &values(site), &[]).await;
            let refused = refused.unwrap_err();
            assert_eq!(error_code(&refused), "PLUGIN_TAB_CONFIG_INVALID", "{site}");
            assert!(refused.to_string().contains("without a path"), "{refused}");
        }
    }

    /// An update that binds a secret saved unbound does not decide for the
    /// user that it was this server's.
    #[tokio::test]
    async fn a_secret_saved_unbound_is_entered_again_once_bound() {
        let pool = pool().await;
        let unbound = token_bound_to(None);
        save(&pool, &unbound, &token(), &[]).await.unwrap();
        let before = settings(&pool, &unbound).await;
        assert_eq!(before.secret_for("token", SITE), Ok(Some("secret")));
        let bound = token_bound_to(Some(SITE));
        let after = settings(&pool, &bound).await;
        assert_eq!(after.secret_for("token", SITE), Ok(None));
        assert!(form(&pool, &bound).await.is_empty());
    }

    #[tokio::test]
    async fn changing_the_origin_forgets_the_secret_created_for_it() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        let mut first = values(SITE);
        first.extend(token());
        save(&pool, &manifest, &first, &[SITE]).await.unwrap();
        let before = settings(&pool, &manifest).await;
        assert_eq!(before.secret_for("token", SITE), Ok(Some("secret")));
        assert_eq!(before.secret_for("token", OTHER), Err(OtherOrigin));
        save(&pool, &manifest, &values(OTHER), &[OTHER])
            .await
            .unwrap();
        let after = settings(&pool, &manifest).await;
        assert_eq!(after.secret_for("token", OTHER), Ok(None));
        assert_eq!(form(&pool, &manifest).await, values(OTHER));
        // A request that read its settings before the change keeps the pair it
        // read: the old secret with the old address, never with the new one.
        assert_eq!(before.secret_for("token", OTHER), Err(OtherOrigin));
        assert_eq!(before.allowed_origins(), [SITE]);
    }

    #[tokio::test]
    async fn a_secret_saved_before_its_origin_goes_nowhere() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        save(&pool, &manifest, &token(), &[]).await.unwrap();
        let saved = settings(&pool, &manifest).await;
        assert_eq!(saved.secret_for("token", SITE), Err(OtherOrigin));
    }

    /// The key held a plain text before the plugin's update made it an origin.
    #[tokio::test]
    async fn a_value_saved_before_it_was_an_origin_is_not_an_agreement() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        for (key, value, secret) in [("site", SITE, false), ("token", "secret", true)] {
            sqlx::query(
                "INSERT INTO plugin_tab_config (plugin_id, key, value, is_secret) \
                 VALUES ('tickets', ?, ?, ?)",
            )
            .bind(key)
            .bind(json!(value).to_string())
            .bind(secret)
            .execute(&pool)
            .await
            .unwrap();
        }
        let saved = settings(&pool, &manifest).await;
        assert!(saved.allowed_origins().is_empty());
        assert!(saved.values().is_empty());
        assert_eq!(saved.secret_for("token", SITE), Err(OtherOrigin));
        assert!(!form(&pool, &manifest).await.contains_key("site"));
        let refused = save(&pool, &manifest, &values(SITE), &[]).await;
        assert_eq!(
            error_code(&refused.unwrap_err()),
            "PLUGIN_TAB_ORIGIN_UNACKNOWLEDGED"
        );
        save(&pool, &manifest, &values(SITE), &[SITE])
            .await
            .unwrap();
        assert_eq!(settings(&pool, &manifest).await.allowed_origins(), [SITE]);
    }

    /// An update of the plugin that binds the secret elsewhere does not carry
    /// the one entered for the previous server along.
    #[tokio::test]
    async fn a_secret_stays_with_the_origin_it_was_entered_for() {
        let pool = pool().await;
        let first = token_bound_to(Some(SITE));
        save(&pool, &first, &token(), &[]).await.unwrap();
        assert_eq!(
            settings(&pool, &first).await.secret_for("token", SITE),
            Ok(Some("secret"))
        );
        let moved = token_bound_to(Some(OTHER));
        let saved = settings(&pool, &moved).await;
        assert_eq!(saved.secret_for("token", OTHER), Ok(None));
        assert_eq!(saved.secret_for("token", SITE), Err(OtherOrigin));
        assert!(form(&pool, &moved).await.is_empty(), "to be entered again");
        // Unbound, it is still that one server's.
        let unbound = token_bound_to(None);
        let saved = settings(&pool, &unbound).await;
        assert_eq!(saved.secret_for("token", SITE), Ok(Some("secret")));
        assert_eq!(saved.secret_for("token", OTHER), Err(OtherOrigin));
        // Entered again for the new server.
        save(&pool, &moved, &token(), &[]).await.unwrap();
        assert_eq!(
            settings(&pool, &moved).await.secret_for("token", OTHER),
            Ok(Some("secret"))
        );
    }
}
