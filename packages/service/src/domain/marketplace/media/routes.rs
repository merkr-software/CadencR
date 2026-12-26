//! `GET /api/marketplace/media/{kind}/{id}/{version}/{slot}?sha256=…`: one
//! verified listing-media image, as the renderer fetches it with its token
//! (as a blob).
use crate::{domain::plugins::state::PluginsState, error::AppError};
use axum::body::Bytes;
use axum::extract::rejection::QueryRejection;
use axum::extract::{Path, Query};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use cadencr_registry_core::MediaType;
use serde::Deserialize;

/// The URL names its exact bytes (`sha256`), and it reaches only the
/// authenticated renderer: cache it there for good, never in a shared proxy.
const CACHE_CONTROL: &str = "private, max-age=31536000, immutable";
/// Opened on its own, the image can run nothing and load nothing.
const CONTENT_SECURITY_POLICY: &str = "default-src 'none'; sandbox";

pub fn router() -> Router<PluginsState> {
    Router::new().route(
        "/api/marketplace/media/{kind}/{id}/{version}/{slot}",
        get(get_marketplace_listing_media),
    )
}

/// The image a request expects.
#[derive(Debug, Deserialize, utoipa::IntoParams)]
#[into_params(parameter_in = Query)]
pub struct MarketplaceMediaQuery {
    /// The signed image's SHA-256 (64 lowercase hex digits), as the catalog
    /// lists it: the image is served only while the verified catalog signs
    /// exactly these bytes, so the response may be cached for good.
    sha256: String,
}

/// The verified bytes of a marketplace entry's icon or gallery image, from
/// the signed catalog this service holds, when it signs the `sha256` the
/// request names. Errors keep the `{error, code}` shape: 400 `BAD_REQUEST`
/// without a lowercase SHA-256 and 400 `MARKETPLACE_STORAGE_INVALID` when
/// the image cache is unsafe or unreadable; 404 `MARKETPLACE_MEDIA_NOT_FOUND`
/// when no verified catalog signs that image or it signs other bytes there;
/// 502 `MARKETPLACE_MEDIA_UNAVAILABLE` when it could not be downloaded or did
/// not match its signed digest, size, type or dimensions.
#[utoipa::path(
    get,
    path = "/api/marketplace/media/{kind}/{id}/{version}/{slot}",
    operation_id = "getMarketplaceListingMedia",
    params(
        ("kind" = String, Path, description = "The entry's kind: provider, theme, tab, lsp or plugin"),
        ("id" = String, Path, description = "The entry's id"),
        ("version" = String, Path, description = "The entry's version"),
        ("slot" = String, Path, description = "`icon`, or `gallery-<n>` counting from 1"),
        MarketplaceMediaQuery,
    ),
    responses(
        (
            status = 200,
            description = "The image's verified bytes, of its signed media type",
            content(("image/png"), ("image/jpeg"), ("image/webp")),
            headers(
                ("Cache-Control" = String, description = "private, max-age=31536000, immutable"),
                ("X-Content-Type-Options" = String, description = "nosniff"),
                ("Content-Security-Policy" = String, description = "default-src 'none'; sandbox"),
            ),
        ),
        (status = 400, description = "BAD_REQUEST: `sha256` is missing or not 64 lowercase hex digits; MARKETPLACE_STORAGE_INVALID: the image cache is unsafe or unreadable"),
        (status = 404, description = "MARKETPLACE_MEDIA_NOT_FOUND: no verified catalog signs this image, or it signs an image of another SHA-256"),
        (status = 500, description = "INTERNAL_ERROR: the image task or response failed"),
        (status = 502, description = "MARKETPLACE_MEDIA_UNAVAILABLE: the image could not be downloaded or verified"),
    )
)]
pub async fn get_marketplace_listing_media(
    Path((kind, id, version, slot)): Path<(String, String, String, String)>,
    query: Result<Query<MarketplaceMediaQuery>, QueryRejection>,
) -> Result<Response, AppError> {
    let sha256 = query
        .ok()
        .map(|Query(query)| query.sha256)
        .filter(|sha256| cadencr_registry_core::is_lower_sha256(sha256))
        .ok_or_else(|| {
            AppError::BadRequest(
                "marketplace media requires a sha256 query parameter of 64 lowercase hex digits"
                    .into(),
            )
        })?;
    let (listing, slot) = super::request(kind, id, version, &slot)?;
    let (media_type, bytes) = super::image(&listing, slot, &sha256).await?;
    image_response(media_type, bytes)
}

fn image_response(media_type: MediaType, bytes: Bytes) -> Result<Response, AppError> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, media_type.as_str())
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, CACHE_CONTROL)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, CONTENT_SECURITY_POLICY)
        .body(axum::body::Body::from(bytes))
        .map_err(|error| AppError::internal(format!("marketplace media response: {error}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt as _;

    #[test]
    fn images_are_served_as_their_signed_type_inert_and_privately_cached() {
        let response = image_response(MediaType::Webp, Bytes::from_static(b"RIFF")).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let header = |name| response.headers().get(name).unwrap().to_str().unwrap();
        assert_eq!(header(header::CONTENT_TYPE), "image/webp");
        assert_eq!(header(header::CONTENT_LENGTH), "4");
        assert_eq!(header(header::CACHE_CONTROL), CACHE_CONTROL);
        assert_eq!(header(header::X_CONTENT_TYPE_OPTIONS), "nosniff");
        assert_eq!(
            header(header::CONTENT_SECURITY_POLICY),
            "default-src 'none'; sandbox"
        );
    }

    /// The status and `{error, code}` body the router answers `uri` with.
    async fn answer(uri: &str) -> (StatusCode, serde_json::Value) {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let app = router().with_state(PluginsState::quiet(pool));
        let response = app
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        (status, serde_json::from_slice(&body).unwrap())
    }

    #[tokio::test]
    async fn unknown_kinds_and_slots_are_not_found_through_the_router() {
        let digest = "a".repeat(64);
        for path in [
            "/api/marketplace/media/theme/ember/1.0.0/banner",
            "/api/marketplace/media/theme/ember/1.0.0/gallery-0",
            "/api/marketplace/media/skill/ember/1.0.0/icon",
        ] {
            let (status, body) = answer(&format!("{path}?sha256={digest}")).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
            assert_eq!(body["code"], "MARKETPLACE_MEDIA_NOT_FOUND", "{path}");
            assert!(body["error"]
                .as_str()
                .is_some_and(|error| !error.is_empty()));
        }
    }

    #[tokio::test]
    async fn a_request_names_the_sha256_of_the_image_it_expects() {
        let path = "/api/marketplace/media/theme/ember/1.0.0/icon";
        for query in [
            String::new(),
            "?sha256=".into(),
            format!("?sha256={}", "A".repeat(64)),
            format!("?sha256={}", "a".repeat(63)),
            format!("?digest={}", "a".repeat(64)),
        ] {
            let (status, body) = answer(&format!("{path}{query}")).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{query}");
            assert_eq!(body["code"], "BAD_REQUEST", "{query}");
            assert!(
                body["error"].as_str().unwrap().contains("sha256"),
                "{query}"
            );
        }
    }
}
