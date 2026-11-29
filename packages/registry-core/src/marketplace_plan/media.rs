//! Listing media in a publication plan: one target per image, mirrored into
//! the plan's own release next to the archives of the entry it describes.
use crate::diagnostics::Diagnostics;
use crate::{MediaImage, MediaSlot, RegistryError, MEDIA_KIND};
use serde_json::{json, Value};

/// The image a publication plan target names: `media:icon` or
/// `media:gallery-<n>`. Never a package or plugin-member target
/// (`<kind>:<id>:<target>`), since no member kind is `media`.
pub fn media_target_slot(target: &str) -> Option<MediaSlot> {
    target
        .strip_prefix(MEDIA_KIND)?
        .strip_prefix(':')
        .and_then(MediaSlot::parse)
}

fn target_name(slot: MediaSlot) -> String {
    format!("{MEDIA_KIND}:{}", slot.name())
}

/// A submission's media mirrored into the plan release.
pub(super) struct MirroredMedia {
    pub(super) targets: Vec<Value>,
    /// The catalog entry signed right after the mirrored package.
    pub(super) entry: Value,
}

/// Mirror a schema-2 submission's `media` (if any) into `release`: targets
/// `media:icon` (asset `media-icon-<sha256>.<ext>`) and `media:gallery-<n>`
/// (asset `media-gallery-<n>-<sha256>.<ext>`), and the media entry with
/// those destination URLs, checked against `mirrored_package` under the
/// publication rules.
pub(super) fn mirror_media(
    submission: &Value,
    mirrored_package: &Value,
    release: &str,
) -> Result<Option<MirroredMedia>, RegistryError> {
    let Some(media) = submission.get("media") else {
        return Ok(None);
    };
    let mut body = media
        .as_object()
        .cloned()
        .ok_or_else(|| RegistryError::single("validated submission media is missing"))?;
    let mut targets = Vec::new();
    if let Some(icon) = body.get_mut("icon") {
        targets.push(mirror_image(icon, MediaSlot::Icon, release)?);
    }
    if let Some(gallery) = body.get_mut("gallery").and_then(Value::as_array_mut) {
        for (index, image) in gallery.iter_mut().enumerate() {
            targets.push(mirror_image(image, MediaSlot::Gallery(index + 1), release)?);
        }
    }
    let entry = crate::media_entry(mirrored_package, &Value::Object(body))
        .ok_or_else(|| RegistryError::single("mirrored package cannot carry listing media"))?;
    let mut errors = Diagnostics::default();
    crate::media::validate_catalog_media(&[mirrored_package.clone(), entry.clone()], &mut errors);
    if !errors.is_empty() {
        return Err(RegistryError::from_messages(errors.into_messages()));
    }
    Ok(Some(MirroredMedia { targets, entry }))
}

/// Point `image` at its mirrored asset and return the plan target that
/// copies it there from the author's release.
fn mirror_image(image: &mut Value, slot: MediaSlot, release: &str) -> Result<Value, RegistryError> {
    let signed: MediaImage = serde_json::from_value(image.clone())
        .map_err(|_| RegistryError::single("validated submission media image is invalid"))?;
    let asset = format!(
        "{MEDIA_KIND}-{}-{}.{}",
        slot.name(),
        signed.sha256,
        signed.media_type.extension()
    );
    let destination = format!("{release}/{asset}");
    image["url"] = json!(destination);
    Ok(json!({"target":target_name(slot),"asset":asset,
        "source_url":signed.url,"destination_url":destination,"sha256":signed.sha256}))
}

#[cfg(test)]
mod tests {
    use super::super::create;
    use serde_json::{json, Value};

    const ICON_SHA: &str = "1111111111111111111111111111111111111111111111111111111111111111";
    const SHOT_SHA: &str = "2222222222222222222222222222222222222222222222222222222222222222";

    /// Media on `release` (the author's source release).
    fn media(release: &str) -> Value {
        json!({"icon":{"url":format!("{release}/icon.png"),"sha256":ICON_SHA,"size":4096,
                "media_type":"image/png","width":256,"height":256},
            "gallery":[{"url":format!("{release}/shot.webp"),"sha256":SHOT_SHA,"size":90000,
                "media_type":"image/webp","width":1600,"height":1000,"caption":"Overview"},
                {"url":format!("{release}/detail.jpeg"),"sha256":ICON_SHA,"size":5000,
                "media_type":"image/jpeg","width":800,"height":600}]})
    }

    /// `(target, asset, source_url, destination_url)` of each media target.
    fn media_targets(plan: &Value) -> Vec<(String, String, String, String)> {
        plan["targets"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|target| crate::media_target_slot(target["target"].as_str().unwrap()).is_some())
            .map(|target| {
                let text = |key: &str| target[key].as_str().unwrap().to_owned();
                (
                    text("target"),
                    text("asset"),
                    text("source_url"),
                    text("destination_url"),
                )
            })
            .collect()
    }

    /// Plan `submission` with `media` and check what every target and the
    /// mirrored entry say against the plan's own release.
    fn assert_mirrored(mut submission: Value, author_release: &str, plan_tag: &str) -> Value {
        submission["media"] = media(author_release);
        crate::validate_submission(&submission).unwrap();
        let plan = create(&submission, "cadencr/registry").unwrap();
        assert_eq!(plan["release"]["tag"], plan_tag);
        let release = format!("https://github.com/cadencr/registry/releases/download/{plan_tag}");
        let expected = [
            (
                "media:icon",
                format!("media-icon-{ICON_SHA}.png"),
                "icon.png",
            ),
            (
                "media:gallery-1",
                format!("media-gallery-1-{SHOT_SHA}.webp"),
                "shot.webp",
            ),
            (
                "media:gallery-2",
                format!("media-gallery-2-{ICON_SHA}.jpg"),
                "detail.jpeg",
            ),
        ]
        .map(|(target, asset, source)| {
            (
                target.to_owned(),
                asset.clone(),
                format!("{author_release}/{source}"),
                format!("{release}/{asset}"),
            )
        });
        assert_eq!(media_targets(&plan), expected);
        let targets = plan["targets"].as_array().unwrap();
        assert!(
            targets
                .iter()
                .rev()
                .take(3)
                .all(|t| t["target"].as_str().unwrap().starts_with("media:")),
            "media targets follow the package targets"
        );
        let entry = &plan["mirrored_media"];
        let body = &entry["package"]["media"];
        assert_eq!(body["icon"]["url"], expected[0].3);
        assert_eq!(body["gallery"][0]["url"], expected[1].3);
        assert_eq!(body["gallery"][0]["caption"], "Overview");
        assert_eq!(body["gallery"][1]["sha256"], ICON_SHA);
        let packages = [plan["mirrored_package"].clone(), entry.clone()];
        let mut errors = crate::diagnostics::Diagnostics::default();
        crate::media::validate_catalog_media(&packages, &mut errors);
        assert!(errors.is_empty(), "{:?}", errors.into_messages());
        assert_eq!(crate::catalog_media(&packages)[0].gallery.len(), 2);
        plan
    }

    #[test]
    fn media_target_names_never_pass_for_package_targets() {
        use crate::{media_target_slot, MediaSlot};
        assert_eq!(media_target_slot("media:icon"), Some(MediaSlot::Icon));
        assert_eq!(
            media_target_slot("media:gallery-8"),
            Some(MediaSlot::Gallery(8))
        );
        for other in [
            "media:gallery-9",
            "media:icon:x",
            "mediaicon",
            "theme",
            "theme:media:icon",
            "darwin-aarch64",
        ] {
            assert_eq!(media_target_slot(other), None, "{other}");
        }
        assert_eq!(super::target_name(MediaSlot::Gallery(2)), "media:gallery-2");
    }

    #[test]
    fn a_theme_mirrors_its_media_into_its_release() {
        let author = "https://github.com/acme/themes/releases/download/v1";
        let submission = json!({"schema_version":2,"package":crate::marketplace::tests::theme(),
            "source":{"repository":"https://github.com/acme/themes","commit":"a".repeat(40),"tag":"v1"},
            "changelog":"Release"});
        let plan = assert_mirrored(submission.clone(), author, "theme-midnight-v1.0.0");
        assert_eq!(
            plan["mirrored_media"]["package"]["media"]["target"],
            json!({"kind":"theme","id":"midnight","version":"1.0.0"})
        );
        assert_eq!(plan["source"]["submission"]["media"], media(author));
        let plain = create(&submission, "cadencr/registry").unwrap();
        assert!(
            plain.get("mirrored_media").is_none(),
            "plans without media keep their exact shape"
        );
    }

    #[test]
    fn a_provider_mirrors_its_media_beside_its_binaries() {
        let repository = "https://github.com/acme/aurora";
        let package = crate::plugin_package::tests::provider_member("aurora-agent", "1.0.0");
        let submission = json!({"schema_version":2,"package":package,"changelog":"Release",
            "source":{"repository":repository,"commit":"a".repeat(40),"tag":"v1.0.0"}});
        let author = format!("{repository}/releases/download/v1.0.0");
        let plan = assert_mirrored(submission, &author, "provider-aurora-agent-v1.0.0");
        assert_eq!(plan["targets"][0]["target"], "darwin-aarch64");
        assert_eq!(
            plan["mirrored_media"]["package"]["media"]["target"]["kind"],
            "provider"
        );
    }

    #[test]
    fn a_plugin_mirrors_its_media_without_member_prefixes() {
        let submission = crate::plugin_package::tests::full_submission();
        let author = "https://github.com/acme/aurora/releases/download/v1.0.0";
        let plan = assert_mirrored(submission, author, "plugin-aurora-v1.0.0");
        for target in plan["targets"].as_array().unwrap() {
            let name = target["target"].as_str().unwrap();
            assert_eq!(
                crate::split_plugin_target(name).is_none(),
                name.starts_with("media:"),
                "{name}"
            );
        }
        assert_eq!(
            plan["mirrored_media"]["package"]["media"]["target"]["id"],
            "aurora"
        );
    }
}
