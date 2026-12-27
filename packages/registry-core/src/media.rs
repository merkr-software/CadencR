//! Listing media: the icon and gallery a marketplace entry is shown with.
//!
//! A signed schema-2 catalog carries them as an entry of their own kind,
//! placed immediately after the top-level entry it describes:
//!
//! ```json
//! {"kind": "media", "package": {"media": {
//!   "target": {"kind": "theme", "id": "ember", "version": "0.1.0"},
//!   "icon": {"url": "…", "sha256": "…", "size": 1, "media_type": "image/png", "width": 512, "height": 512},
//!   "gallery": [{"url": "…", "sha256": "…", "size": 1, "media_type": "image/webp",
//!                "width": 1600, "height": 1000, "caption": "…"}]
//! }}}
//! ```
//!
//! Apps released before listing media skip an entry of a kind they do not
//! know (since 0.16.0), so media never changes what those apps verify,
//! install or show. Every image is an asset of the release that holds the
//! described entry's archives, bound by SHA-256, size, type and dimensions.
use serde::{Deserialize, Serialize};
use serde_json::Value;

mod image;
mod placement;
mod rules;
mod validate;
use crate::GitHubReleaseArchive;
pub use image::{inspect_media_bytes, verify_media_bytes, MediaInfo};
pub(crate) use placement::{declared_target, media_key, sort_packages};
use rules::{entry_releases, image_problem, parse_image, target_of, Role};
pub(crate) use validate::{validate_catalog_media, validate_submission_media};

/// The catalog kind of a listing-media entry.
pub const MEDIA_KIND: &str = "media";
/// The most gallery images one entry may show.
pub const MAX_GALLERY_IMAGES: usize = 8;
pub const MAX_ICON_BYTES: u64 = 1024 * 1024;
pub const MAX_GALLERY_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
pub(crate) const MAX_DIMENSION: u32 = 8192;
const MIN_ICON_DIMENSION: u32 = 64;
const MAX_ICON_DIMENSION: u32 = 2048;
const MAX_CAPTION_CHARS: usize = 160;
/// The kinds listing media may describe: every top-level catalog kind.
pub const MEDIA_TARGET_KINDS: [&str; 6] = ["provider", "theme", "tab", "page", "lsp", "plugin"];

/// The raster formats listing media may use. Never SVG: an image served from
/// the app's own origin must not be able to run script.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MediaType {
    #[serde(rename = "image/png")]
    Png,
    #[serde(rename = "image/jpeg")]
    Jpeg,
    #[serde(rename = "image/webp")]
    Webp,
}

impl MediaType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
        }
    }
    /// The canonical asset extension, without its dot.
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Webp => "webp",
        }
    }
    fn parse(value: &str) -> Option<Self> {
        match value {
            "image/png" => Some(Self::Png),
            "image/jpeg" => Some(Self::Jpeg),
            "image/webp" => Some(Self::Webp),
            _ => None,
        }
    }
    fn names_asset(self, lower_asset: &str) -> bool {
        let extensions: &[&str] = match self {
            Self::Png => &[".png"],
            Self::Jpeg => &[".jpg", ".jpeg"],
            Self::Webp => &[".webp"],
        };
        extensions.iter().any(|ext| lower_asset.ends_with(ext))
    }
}

/// One signed image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaImage {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub media_type: MediaType,
    pub width: u32,
    pub height: u32,
    /// Gallery images only: what it shows, also its accessible name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
}

/// The top-level entry an icon and gallery describe.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaTarget {
    pub kind: String,
    pub id: String,
    pub version: String,
}

impl std::fmt::Display for MediaTarget {
    /// `theme ember@1.0.0`.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} {}@{}", self.kind, self.id, self.version)
    }
}

/// An entry's listing media, as a consumed catalog signs it: only usable
/// images, each gallery image under its signed position.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListingMedia {
    pub target: MediaTarget,
    pub icon: Option<MediaImage>,
    pub gallery: Vec<GalleryImage>,
}

/// A usable gallery image and its slot. The slot is the image's position in
/// the signed gallery, so an image this build drops never renumbers the
/// others: every reader names the same image `gallery-<n>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GalleryImage {
    pub slot: MediaSlot,
    pub image: MediaImage,
}

/// One image of an entry's media: `icon`, or `gallery-<n>` counting from 1
/// (the same names publication plans give their targets).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaSlot {
    Icon,
    Gallery(usize),
}

impl MediaSlot {
    pub fn parse(value: &str) -> Option<Self> {
        if value == "icon" {
            return Some(Self::Icon);
        }
        let position = value.strip_prefix("gallery-")?;
        if position.starts_with('0') || !position.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let position = position.parse::<usize>().ok()?;
        (1..=MAX_GALLERY_IMAGES)
            .contains(&position)
            .then_some(Self::Gallery(position))
    }
    pub fn name(self) -> String {
        match self {
            Self::Icon => "icon".into(),
            Self::Gallery(position) => format!("gallery-{position}"),
        }
    }
}

impl ListingMedia {
    pub fn image(&self, slot: MediaSlot) -> Option<&MediaImage> {
        match slot {
            MediaSlot::Icon => self.icon.as_ref(),
            MediaSlot::Gallery(_) => self
                .gallery
                .iter()
                .find(|entry| entry.slot == slot)
                .map(|entry| &entry.image),
        }
    }
}

/// Whether `value` is a listing-media catalog entry.
pub fn is_media_entry(value: &Value) -> bool {
    value.get("kind").and_then(Value::as_str) == Some(MEDIA_KIND)
}

/// The release asset `url` names when it is a canonical GitHub release asset
/// named for `media_type`: the only URLs a usable image may have.
pub fn media_release_asset(url: &str, media_type: MediaType) -> Option<GitHubReleaseArchive> {
    crate::release_archive::parse_github_release_asset_url(url, |lower| {
        media_type.names_asset(lower)
    })
}

/// The listing-media entry a publication signs right after `target_entry`:
/// `media` is the submission's `{icon?, gallery?}` with mirrored URLs.
pub fn media_entry(target_entry: &Value, media: &Value) -> Option<Value> {
    let target = target_of(target_entry)?;
    let mut body = media.as_object()?.clone();
    body.insert("target".into(), serde_json::to_value(target).ok()?);
    Some(serde_json::json!({"kind": MEDIA_KIND, "package": {MEDIA_KIND: body}}))
}

/// Every usable listing-media entry of a consumed catalog, in catalog order.
///
/// An entry counts only right after the top-level entry it names, and only
/// its well-formed images count: a newer registry may sign a format or field
/// this build does not know, which drops that image (or entry), never the
/// catalog.
pub fn catalog_media(packages: &[Value]) -> Vec<ListingMedia> {
    packages
        .windows(2)
        .filter_map(|pair| consumed_media(&pair[0], &pair[1]))
        .collect()
}

/// The listing media of one top-level entry, if a consumed catalog signs any:
/// what [`catalog_media`] reads for `target`, though only the media entries
/// that declare `target` are read at all.
pub fn listing_media(packages: &[Value], target: &MediaTarget) -> Option<ListingMedia> {
    packages
        .windows(2)
        .filter(|pair| declares(&pair[1], target))
        .find_map(|pair| consumed_media(&pair[0], &pair[1]))
}

/// Whether `entry` is a media entry whose declared target is `target`,
/// compared in place.
fn declares(entry: &Value, target: &MediaTarget) -> bool {
    let Some(declared) = entry
        .pointer("/package/media/target")
        .filter(|_| is_media_entry(entry))
    else {
        return false;
    };
    let field = |key: &str| declared.get(key).and_then(Value::as_str);
    field("kind") == Some(target.kind.as_str())
        && field("id") == Some(target.id.as_str())
        && field("version") == Some(target.version.as_str())
}

fn consumed_media(target_entry: &Value, entry: &Value) -> Option<ListingMedia> {
    if !is_media_entry(entry) {
        return None;
    }
    let body = entry.pointer("/package/media")?.as_object()?;
    let target = target_of(target_entry)?;
    let declared: MediaTarget = serde_json::from_value(body.get("target")?.clone()).ok()?;
    if declared != target {
        return None;
    }
    let releases = entry_releases(target_entry);
    let usable = |value: &Value, role: Role| {
        let object = value.as_object()?;
        image_problem(object, role, &releases)
            .is_none()
            .then(|| parse_image(object, role))?
    };
    let icon = body.get("icon").and_then(|icon| usable(icon, Role::Icon));
    let gallery: Vec<GalleryImage> = body
        .get("gallery")
        .and_then(Value::as_array)
        .map(|images| {
            images
                .iter()
                .take(MAX_GALLERY_IMAGES)
                .enumerate()
                .filter_map(|(index, image)| {
                    Some(GalleryImage {
                        slot: MediaSlot::Gallery(index + 1),
                        image: usable(image, Role::Gallery)?,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (icon.is_some() || !gallery.is_empty()).then_some(ListingMedia {
        target,
        icon,
        gallery,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::Diagnostics;
    use serde_json::json;

    const RELEASE: &str =
        "https://github.com/cadencr/registry/releases/download/theme-ember-v1.0.0";

    fn theme() -> Value {
        let mut theme = crate::marketplace::tests::theme();
        theme["package"]["theme"]["id"] = json!("ember");
        theme["package"]["theme"]["repository"] = json!("https://github.com/cadencr/registry");
        theme["package"]["theme"]["distribution"]["archive"] =
            json!(format!("{RELEASE}/theme.tar.gz"));
        theme
    }

    fn image(name: &str, width: u32, height: u32) -> Value {
        json!({"url": format!("{RELEASE}/{name}"), "sha256": "a".repeat(64), "size": 2048,
            "media_type": "image/png", "width": width, "height": height})
    }

    fn media() -> Value {
        let mut shot = image("media-gallery-1.png", 1600, 1000);
        shot["caption"] = json!("A conversation in Ember");
        json!({"icon": image("media-icon.png", 512, 512), "gallery": [shot]})
    }

    fn publish_errors(packages: &[Value]) -> Vec<String> {
        let mut errors = Diagnostics::default();
        validate_catalog_media(packages, &mut errors);
        errors.into_messages()
    }

    #[test]
    fn a_placed_entry_is_read_with_its_target() {
        let theme = theme();
        let entry = media_entry(&theme, &media()).unwrap();
        assert_eq!(entry["kind"], "media");
        assert_eq!(
            entry["package"]["media"]["target"],
            json!({"kind":"theme","id":"ember","version":"1.0.0"})
        );
        let packages = [theme, entry];
        assert!(
            publish_errors(&packages).is_empty(),
            "{:?}",
            publish_errors(&packages)
        );
        let read = catalog_media(&packages);
        assert_eq!(read.len(), 1);
        assert_eq!(read[0].icon.as_ref().unwrap().width, 512);
        assert_eq!(
            read[0].gallery[0].image.caption.as_deref(),
            Some("A conversation in Ember")
        );
        let found = listing_media(&packages, &read[0].target).unwrap();
        assert_eq!(found.target.to_string(), "theme ember@1.0.0");
        let first = found.gallery.first().map(|entry| &entry.image);
        assert_eq!(found.image(MediaSlot::Gallery(1)), first);
        assert!(found.image(MediaSlot::Gallery(2)).is_none());
    }

    #[test]
    fn one_entry_is_read_without_the_rest_of_the_catalog() {
        let ember = theme();
        let mut graphite = theme();
        graphite["package"]["theme"]["id"] = json!("graphite");
        let target = |id: &str| MediaTarget {
            kind: "theme".into(),
            id: id.into(),
            version: "1.0.0".into(),
        };
        let ember_media = media_entry(&ember, &media()).unwrap();
        let mut broken = media_entry(&graphite, &media()).unwrap();
        broken["package"]["media"]["icon"] = json!("not an image");
        broken["package"]["media"]["gallery"] = json!(null);
        // Misplaced copies naming ember: never read, whatever they carry.
        let mut misplaced = ember_media.clone();
        misplaced["package"]["media"]["icon"]["width"] = json!(1024);
        let packages = [
            misplaced.clone(),
            graphite.clone(),
            broken,
            misplaced,
            ember,
            ember_media,
        ];
        let found = listing_media(&packages, &target("ember")).unwrap();
        assert_eq!(found.icon.as_ref().unwrap().width, 512);
        assert_eq!(
            Some(found),
            catalog_media(&packages)
                .into_iter()
                .find(|media| media.target == target("ember")),
            "the same media catalog_media reads"
        );
        assert!(listing_media(&packages, &target("graphite")).is_none());
        let mut other_kind = target("ember");
        other_kind.kind = "tab".into();
        assert!(listing_media(&packages, &other_kind).is_none());
    }

    #[test]
    fn slots_parse_exactly() {
        assert_eq!(MediaSlot::parse("icon"), Some(MediaSlot::Icon));
        assert_eq!(MediaSlot::parse("gallery-8"), Some(MediaSlot::Gallery(8)));
        for bad in [
            "gallery-0",
            "gallery-9",
            "gallery-01",
            "gallery-",
            "gallery-+1",
            "Icon",
        ] {
            assert_eq!(MediaSlot::parse(bad), None, "{bad}");
        }
        assert_eq!(MediaSlot::Gallery(3).name(), "gallery-3");
    }

    #[test]
    fn consumers_drop_what_they_cannot_use_without_failing() {
        let theme = theme();
        let mut future = media_entry(&theme, &media()).unwrap();
        future["package"]["media"]["video"] = json!({"url": "x"});
        future["package"]["media"]["gallery"][0]["blurhash"] = json!("L6Pj0^");
        future["package"]["media"]["icon"]["media_type"] = json!("image/avif");
        let read = catalog_media(&[theme.clone(), future.clone()]);
        assert!(
            read[0].icon.is_none(),
            "an unknown format drops only that image"
        );
        assert_eq!(read[0].gallery.len(), 1, "unknown fields are ignored");
        let mut later = future["package"]["media"]["gallery"][0].clone();
        later["url"] = json!(format!("{RELEASE}/media-gallery-2.png"));
        let mut renumbered = future.clone();
        renumbered["package"]["media"]["gallery"][0]["media_type"] = json!("image/heic");
        renumbered["package"]["media"]["gallery"]
            .as_array_mut()
            .unwrap()
            .push(later);
        let read = catalog_media(&[theme.clone(), renumbered]);
        assert_eq!(
            read[0].gallery[0].slot,
            MediaSlot::Gallery(2),
            "never renumbered"
        );
        assert!(read[0].image(MediaSlot::Gallery(1)).is_none());
        // Misplaced, or naming another entry: not this entry's media.
        assert!(catalog_media(&[future.clone(), theme.clone()]).is_empty());
        let mut other = future;
        other["package"]["media"]["target"]["version"] = json!("2.0.0");
        assert!(catalog_media(&[theme.clone(), other]).is_empty());
        // Hosted outside the entry's release: never fetched.
        let mut foreign = media();
        foreign["icon"]["url"] =
            json!("https://github.com/evil/assets/releases/download/v1/icon.png");
        foreign["gallery"][0]["url"] = json!(format!("{RELEASE}/shot.webp"));
        assert!(catalog_media(&[theme.clone(), media_entry(&theme, &foreign).unwrap()]).is_empty());
    }

    #[test]
    fn consumed_catalogs_with_media_stay_valid() {
        let theme = theme();
        let (generated, expires) = (
            (chrono::Utc::now() - chrono::Duration::minutes(1))
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            (chrono::Utc::now() + chrono::Duration::days(1))
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        );
        let mut broken = media_entry(&theme, &media()).unwrap();
        broken["package"]["media"]["icon"] = json!("not an image");
        let index = json!({"schema_version": 2, "generated_at": generated, "expires_at": expires,
            "packages": [theme, broken]});
        let consume = crate::marketplace::Rules::Consume;
        crate::index::validate_index_with(&index, chrono::Utc::now(), false, consume).unwrap();
        let publish = crate::index::validate_index_with(
            &index,
            chrono::Utc::now(),
            false,
            crate::marketplace::Rules::Publish,
        );
        assert!(publish
            .unwrap_err()
            .to_string()
            .contains("icon must be an object"));
    }

    #[test]
    fn publication_is_closed_placed_and_strict() {
        let theme = theme();
        let entry = media_entry(&theme, &media()).unwrap();
        assert!(!publish_errors(&[entry.clone(), theme.clone()]).is_empty());
        assert!(
            !publish_errors(&[theme.clone(), entry.clone(), entry.clone()]).is_empty(),
            "one per entry"
        );
        let mutate = |pointer: &str, value: Value| {
            let mut bad = entry.clone();
            *bad.pointer_mut(pointer).unwrap() = value;
            publish_errors(&[theme.clone(), bad])
        };
        for (pointer, value) in [
            ("/package/media/target/id", json!("graphite")),
            ("/package/media/icon/width", json!(256)),
            ("/package/media/icon/width", json!(32)),
            ("/package/media/icon/size", json!(MAX_ICON_BYTES + 1)),
            ("/package/media/icon/sha256", json!("A".repeat(64))),
            ("/package/media/icon/media_type", json!("image/svg+xml")),
            (
                "/package/media/icon/url",
                json!(format!("{RELEASE}/media-icon.webp")),
            ),
            (
                "/package/media/icon/url",
                json!(format!("{RELEASE}/media-icon.png?x=1")),
            ),
            ("/package/media/gallery", json!([])),
            ("/package/media/gallery/0/caption", json!(" ")),
            ("/package/media/gallery/0/caption", json!("line\nbreak")),
            ("/package/media/gallery/0/width", json!(9000)),
        ] {
            assert!(
                !mutate(pointer, value.clone()).is_empty(),
                "{pointer} = {value}"
            );
        }
        let mut extra = entry.clone();
        extra["package"]["media"]["icon"]["caption"] = json!("icons have no caption");
        assert!(!publish_errors(&[theme.clone(), extra]).is_empty());
        let mut extra = entry.clone();
        extra["package"]["media"]["video"] = json!([]);
        assert!(!publish_errors(&[theme.clone(), extra]).is_empty());
        let mut empty = entry;
        empty["package"]["media"] = json!({"target": empty["package"]["media"]["target"].clone()});
        assert!(!publish_errors(&[theme, empty]).is_empty());
    }

    #[test]
    fn submissions_carry_media_on_their_source_release() {
        let mut submission = json!({"schema_version": 2, "package": theme(), "media": media(),
            "source": {"repository": "https://github.com/cadencr/registry", "commit": "b".repeat(40),
                "tag": "theme-ember-v1.0.0"}, "changelog": "Release"});
        crate::validate_submission(&submission).unwrap();
        submission["media"]["gallery"][0]["url"] =
            json!("https://github.com/cadencr/registry/releases/download/other/media.png");
        assert!(crate::validate_submission(&submission).is_err());
        submission["schema_version"] = json!(1);
        assert!(crate::validate_submission(&submission)
            .unwrap_err()
            .to_string()
            .contains("submission.media is not allowed"));
    }
}
