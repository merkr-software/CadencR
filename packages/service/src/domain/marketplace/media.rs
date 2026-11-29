//! Listing media: the icon and gallery images a signed catalog entry is
//! shown with, resolved from the catalogs this service has verified and
//! served from a digest-addressed disk cache.
//!
//! The renderer cannot point an `<img>` at a GitHub release (its CSP allows
//! `'self'`, `data:` and `blob:` only) nor send its token with one, so it
//! fetches `GET /api/marketplace/media/{kind}/{id}/{version}/{slot}?sha256=…`
//! as a blob. The digest makes the URL name exact bytes, so the renderer may
//! cache it for good: a catalog that signs other bytes there is never served.
use super::{download, storage};
use crate::error::AppError;
use axum::body::Bytes;
use axum::http::StatusCode;
use cadencr_registry_core::{MediaSlot, MediaTarget, MediaType, MEDIA_TARGET_KINDS};

mod cache;
mod lookup;
pub mod routes;

/// No verified catalog signs the image a request names.
fn not_found(message: impl Into<String>) -> AppError {
    AppError::coded(
        StatusCode::NOT_FOUND,
        "MARKETPLACE_MEDIA_NOT_FOUND",
        message.into(),
    )
}
/// The signed image exists but could not be fetched or did not verify.
fn unavailable(message: impl Into<String>) -> AppError {
    AppError::coded(
        StatusCode::BAD_GATEWAY,
        "MARKETPLACE_MEDIA_UNAVAILABLE",
        message.into(),
    )
}

/// The listing and slot a request names, or why it names none.
fn request(
    kind: String,
    id: String,
    version: String,
    slot: &str,
) -> Result<(MediaTarget, MediaSlot), AppError> {
    if !MEDIA_TARGET_KINDS.contains(&kind.as_str()) {
        return Err(not_found(format!(
            "marketplace media: {kind} is not a marketplace kind"
        )));
    }
    let slot = MediaSlot::parse(slot).ok_or_else(|| {
        not_found(format!(
            "marketplace media slot {slot} is neither icon nor gallery-1 to gallery-8"
        ))
    })?;
    Ok((MediaTarget { kind, id, version }, slot))
}

/// The verified bytes of `listing`'s `slot` image, with its signed type,
/// when its signed SHA-256 is `sha256`.
async fn image(
    listing: &MediaTarget,
    slot: MediaSlot,
    sha256: &str,
) -> Result<(MediaType, Bytes), AppError> {
    let image = lookup::signed_image(listing, slot).await?;
    if image.sha256 != sha256 {
        return Err(other_image(listing, slot));
    }
    let media_type = image.media_type;
    let bytes = cache::verified_bytes(storage::root(), &image, move |url, limit| async move {
        download::download_media(&url, media_type, limit).await
    })
    .await?;
    Ok((media_type, bytes))
}

/// The request names bytes the verified catalog no longer signs there.
fn other_image(listing: &MediaTarget, slot: MediaSlot) -> AppError {
    not_found(format!(
        "marketplace media: the verified catalog signs a different {} image for {listing}",
        slot.name()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(error: AppError) -> &'static str {
        match error {
            AppError::Coded { code, .. } => code,
            other => panic!("expected a coded error, got {other:?}"),
        }
    }

    #[test]
    fn requests_name_a_marketplace_kind_and_a_signed_slot() {
        let (listing, slot) =
            request("theme".into(), "ember".into(), "1.0.0".into(), "gallery-2").unwrap();
        assert_eq!(listing.to_string(), "theme ember@1.0.0");
        assert_eq!(slot, MediaSlot::Gallery(2));
        let other = other_image(&listing, slot);
        assert!(
            other
                .to_string()
                .contains("signs a different gallery-2 image"),
            "{other}"
        );
        assert_eq!(code(other), "MARKETPLACE_MEDIA_NOT_FOUND");
        for kind in MEDIA_TARGET_KINDS {
            assert!(request(kind.into(), "x".into(), "1.0.0".into(), "icon").is_ok());
        }
        for (kind, slot) in [
            ("media", "icon"),
            ("skill", "icon"),
            ("theme", "gallery-0"),
            ("theme", "gallery-9"),
            ("theme", "banner"),
            ("theme", "../icon"),
        ] {
            let error = request(kind.into(), "x".into(), "1.0.0".into(), slot).unwrap_err();
            assert_eq!(code(error), "MARKETPLACE_MEDIA_NOT_FOUND", "{kind} {slot}");
        }
    }
}
