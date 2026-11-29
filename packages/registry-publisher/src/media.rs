//! Listing-media assets of a publication plan (`media:icon`,
//! `media:gallery-<n>`): verified as images against the plan's signed
//! `mirrored_media`, never as archives.
use std::path::Path;

use cadencr_registry_core::{ListingMedia, MediaImage, MediaSlot, MAX_GALLERY_IMAGES};
use serde_json::Value;

use crate::PublisherError;

/// The most media targets one plan may carry: an icon and a full gallery.
pub(crate) const MAX_MEDIA_TARGETS: usize = 1 + MAX_GALLERY_IMAGES;

/// The catalog entries a publication plan signs: its mirrored package, then
/// its listing media when it has any and the catalog carries media
/// (`listing_media`, the `marketplace-v2-media` channel only). Without it the
/// mirrored images stay release assets no catalog names.
pub(crate) fn catalog_entries(
    plan: &Value,
    listing_media: bool,
) -> impl Iterator<Item = Value> + '_ {
    let media = plan
        .get("mirrored_media")
        .filter(|_| listing_media)
        .cloned();
    std::iter::once(plan["mirrored_package"].clone()).chain(media)
}

/// The listing media a plan mirrors, or `None` for a plan without media.
pub(crate) fn plan_media(plan: &Value) -> Result<Option<ListingMedia>, PublisherError> {
    let Some(entry) = plan.get("mirrored_media") else {
        return Ok(None);
    };
    let package = plan
        .get("mirrored_package")
        .ok_or_else(|| PublisherError::new("publication plan mirrored package is missing"))?;
    cadencr_registry_core::catalog_media(&[package.clone(), entry.clone()])
        .into_iter()
        .next()
        .map(Some)
        .ok_or_else(|| PublisherError::new("publication plan listing media is invalid"))
}

/// Every image of `media` with the slot that names it.
pub(crate) fn images(media: &ListingMedia) -> impl Iterator<Item = (MediaSlot, &MediaImage)> {
    std::iter::once(MediaSlot::Icon)
        .chain((1..=MAX_GALLERY_IMAGES).map(MediaSlot::Gallery))
        .filter_map(|slot| media.image(slot).map(|image| (slot, image)))
}

/// One plan target, as far as media binding is concerned.
pub(crate) struct PlannedAsset<'a> {
    pub(crate) target: &'a str,
    pub(crate) destination_url: &'a str,
    pub(crate) sha256: &'a str,
}

/// Every media target names an image of the plan's media at its exact
/// destination and digest, and every image has exactly one target.
pub(crate) fn check_plan_targets<'a>(
    media: Option<&ListingMedia>,
    targets: impl IntoIterator<Item = PlannedAsset<'a>>,
) -> Result<(), PublisherError> {
    let mut planned = Vec::new();
    for target in targets {
        let Some(slot) = cadencr_registry_core::media_target_slot(target.target) else {
            continue;
        };
        let image = media
            .and_then(|media| media.image(slot))
            .ok_or_else(|| unbound(target.target))?;
        if image.url != target.destination_url
            || image.sha256 != target.sha256
            || planned.contains(&slot)
        {
            return Err(unbound(target.target));
        }
        planned.push(slot);
    }
    // Each planned slot is an image of `media` and none repeats, so the two
    // sets are equal exactly when every image is planned.
    if media.is_some_and(|media| images(media).any(|(slot, _)| !planned.contains(&slot))) {
        return Err(PublisherError::new(
            "publication plan listing media and media targets differ",
        ));
    }
    Ok(())
}

fn unbound(target: &str) -> PublisherError {
    PublisherError::new(format!(
        "publication target {target} does not match the plan's listing media"
    ))
}

/// Verify a staged or downloaded file against its signed image: exact size
/// and SHA-256, then the format and dimensions its header declares.
pub(crate) fn verify_media_file(image: &MediaImage, path: &Path) -> Result<(), PublisherError> {
    let bytes = crate::fs::read_bounded(
        path,
        cadencr_registry_core::MAX_GALLERY_IMAGE_BYTES,
        "listing media",
    )?;
    cadencr_registry_core::verify_media_bytes(&bytes, image)?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use serde_json::json;
    use sha2::{Digest as _, Sha256};

    // A complete PNG of `width` × `height`, for the icon and gallery alike.
    pub(crate) use cadencr_plugin_core::raster::test_support::png;

    /// The submission `media` object for `(name, bytes, width, height)`
    /// images on `release`: the first is the icon, the rest the gallery.
    pub(crate) fn submission_media(release: &str, images: &[(&str, &[u8], u32, u32)]) -> Value {
        let image = |(name, bytes, width, height): &(&str, &[u8], u32, u32)| {
            json!({"url":format!("{release}/{name}"),"sha256":crate::hex(&Sha256::digest(bytes)),
                "size":bytes.len(),"media_type":"image/png","width":width,"height":height})
        };
        let (icon, gallery) = images.split_first().expect("an icon");
        json!({"icon":image(icon),"gallery":gallery.iter().map(image).collect::<Vec<_>>()})
    }

    fn plan() -> Value {
        let theme = json!({"kind":"theme","package":{"theme":{"id":"ember","name":"Ember",
            "description":"Theme","version":"1.0.0","document_version":1,"license":"MIT",
            "repository":"https://github.com/acme/ember","distribution":{
                "archive":"https://github.com/acme/ember/releases/download/v1.0.0/theme.tar.gz",
                "sha256":"a".repeat(64)}},
            "host":{"publisher":"acme","compatibility":{"min_app_version":"0.1.0"}}}});
        let release = "https://github.com/acme/ember/releases/download/v1.0.0";
        let icon = png(64, 64);
        let shot = png(800, 600);
        let second = png(1600, 1000);
        let submission = json!({"schema_version":2,"package":theme,"changelog":"Release",
            "source":{"repository":"https://github.com/acme/ember","commit":"a".repeat(40),"tag":"v1.0.0"},
            "media":submission_media(release, &[("icon.png", &icon, 64, 64),
                ("shot.png", &shot, 800, 600), ("second.png", &second, 1600, 1000)])});
        cadencr_registry_core::create_publication_plan(&submission, "cadencr/registry").unwrap()
    }

    fn assets(plan: &Value) -> Vec<(String, String, String)> {
        plan["targets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| {
                let text = |key: &str| t[key].as_str().unwrap().to_owned();
                (text("target"), text("destination_url"), text("sha256"))
            })
            .collect()
    }

    fn check(plan: &Value, assets: &[(String, String, String)]) -> Result<(), PublisherError> {
        let media = plan_media(plan)?;
        check_plan_targets(
            media.as_ref(),
            assets
                .iter()
                .map(|(target, destination_url, sha256)| PlannedAsset {
                    target,
                    destination_url,
                    sha256,
                }),
        )
    }

    #[test]
    fn only_a_media_channel_catalog_signs_the_mirrored_media() {
        let plan = plan();
        let kinds = |listing_media| {
            catalog_entries(&plan, listing_media)
                .map(|entry| entry["kind"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>()
        };
        assert_eq!(kinds(true), ["theme", "media"]);
        assert_eq!(kinds(false), ["theme"]);
        let mut bare = plan.clone();
        bare.as_object_mut().unwrap().remove("mirrored_media");
        assert_eq!(catalog_entries(&bare, true).count(), 1);
    }

    #[test]
    fn plan_targets_and_media_bind_each_other() {
        let plan = plan();
        let planned = assets(&plan);
        check(&plan, &planned).unwrap();
        let media = plan_media(&plan).unwrap().unwrap();
        assert_eq!(
            images(&media).map(|(slot, _)| slot).collect::<Vec<_>>(),
            [
                MediaSlot::Icon,
                MediaSlot::Gallery(1),
                MediaSlot::Gallery(2)
            ]
        );
        let mut retargeted = planned.clone();
        retargeted.last_mut().unwrap().2 = "f".repeat(64);
        assert!(check(&plan, &retargeted).is_err());
        let missing = planned[..planned.len() - 1].to_vec();
        assert!(check(&plan, &missing)
            .unwrap_err()
            .to_string()
            .contains("differ"));
        let mut stray = planned.clone();
        stray.push(("media:gallery-3".into(), String::new(), String::new()));
        assert!(check(&plan, &stray).is_err());
        let mut bare = plan.clone();
        bare.as_object_mut().unwrap().remove("mirrored_media");
        assert!(plan_media(&bare).unwrap().is_none());
        assert!(check(&bare, &planned).is_err());
        // As many targets as images, but gallery-1 twice and gallery-2 never.
        let mut repeated = planned.clone();
        let last = repeated.len() - 1;
        assert_eq!(repeated[last].0, "media:gallery-2");
        repeated[last] = repeated[last - 1].clone();
        assert!(check(&plan, &repeated).is_err(), "one target per image");
        let mut broken = plan;
        broken["mirrored_media"]["package"]["media"]["target"]["version"] = json!("2.0.0");
        assert!(plan_media(&broken).is_err());
    }
}
