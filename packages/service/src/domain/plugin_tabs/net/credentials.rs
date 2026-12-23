//! The plaintext behind the credential placeholders of a relayed request.
//! Resolved here, sent upstream, never returned to the page.

use std::collections::BTreeMap;

use axum::http::StatusCode;
use base64::Engine as _;

use super::headers::{placeholders, Placeholder};
use crate::domain::plugin_tabs::config::Settings;
use crate::error::AppError;

/// Every placeholder of `headers`, keyed by its exact text. 400
/// `PLUGIN_TAB_SECRET_UNKNOWN` for one that is not a declared setting with a
/// value, 403 `PLUGIN_TAB_SECRET_ORIGIN_DENIED` for a secret bound to another
/// origin than `target`.
pub(super) fn resolve(
    settings: &Settings<'_>,
    target: &str,
    headers: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, AppError> {
    let mut resolved = BTreeMap::new();
    let mut readable = None;
    for (text, placeholder) in headers.values().flat_map(|value| placeholders(value)) {
        if resolved.contains_key(text) {
            continue;
        }
        let key = placeholder.secret_key();
        let secret = settings
            .secret_for(key, target)
            .map_err(|_| {
                AppError::coded(
                    StatusCode::FORBIDDEN,
                    "PLUGIN_TAB_SECRET_ORIGIN_DENIED",
                    format!("`{key}` is not for {target}"),
                )
            })?
            .ok_or_else(|| unknown(key, "declared secret"))?;
        let value = match placeholder {
            Placeholder::Secret(_) => secret.to_string(),
            Placeholder::Basic { user, .. } => {
                let user = readable
                    .get_or_insert_with(|| settings.values())
                    .get(user)
                    .and_then(|value| value.as_str())
                    .ok_or_else(|| unknown(user, "declared text setting"))?;
                base64::engine::general_purpose::STANDARD.encode(format!("{user}:{secret}"))
            }
        };
        resolved.insert(text.to_string(), value);
    }
    Ok(resolved)
}

fn unknown(key: &str, what: &str) -> AppError {
    AppError::coded(
        StatusCode::BAD_REQUEST,
        "PLUGIN_TAB_SECRET_UNKNOWN",
        format!("`{key}` is not a {what} with a value"),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::domain::plugin_tabs::config;
    use crate::domain::plugin_tabs::test_support::{error_code, page_manifest, pool};

    const SITE: &str = "https://acme.example.com";

    #[tokio::test]
    async fn basic_credentials_are_encoded_here_and_only_for_their_origin() {
        let pool = pool().await;
        let manifest = page_manifest("tickets");
        let values = BTreeMap::from([
            ("site".to_string(), json!(SITE)),
            ("email".to_string(), json!("a@acme.test")),
            ("token".to_string(), json!("t0ken")),
        ]);
        config::write(&pool, "tickets", &manifest, None, &values, &[SITE.into()])
            .await
            .unwrap();
        let settings = Settings::load(&pool, "tickets", &manifest, None)
            .await
            .unwrap();
        let resolve = |target: &str, value: &str| {
            let headers = BTreeMap::from([("authorization".to_string(), value.to_string())]);
            super::resolve(&settings, target, &headers)
        };
        let resolved = resolve(SITE, "Basic {{basic:email:token}}").unwrap();
        assert_eq!(
            resolved["{{basic:email:token}}"],
            "YUBhY21lLnRlc3Q6dDBrZW4="
        );
        for value in ["Basic {{basic:email:token}}", "{{secret:token}}"] {
            let error = resolve("https://api.example.com", value).unwrap_err();
            assert_eq!(error_code(&error), "PLUGIN_TAB_SECRET_ORIGIN_DENIED");
        }
        for value in ["{{basic:token:token}}", "{{secret:email}}"] {
            let error = resolve(SITE, value).unwrap_err();
            assert_eq!(error_code(&error), "PLUGIN_TAB_SECRET_UNKNOWN");
        }
    }
}
