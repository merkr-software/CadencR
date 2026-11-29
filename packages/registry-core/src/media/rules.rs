//! The field-level rules every reader and the publisher share: what an
//! entry media may describe, the releases its images may live in, and what
//! makes one image usable.
use super::{MediaImage, MediaTarget, MediaType};
use super::{MAX_CAPTION_CHARS, MAX_DIMENSION, MAX_GALLERY_IMAGE_BYTES, MAX_ICON_BYTES};
use super::{MAX_ICON_DIMENSION, MEDIA_TARGET_KINDS, MIN_ICON_DIMENSION};
use serde_json::{Map, Value};

/// The kind, id and version of a top-level entry media may describe. Every
/// marketplace kind is one today; the check binds media to the exported
/// [`MEDIA_TARGET_KINDS`] readers validate requests with, should a new kind
/// join the catalog.
pub(super) fn target_of(entry: &Value) -> Option<MediaTarget> {
    let kind = crate::marketplace_package_kind(entry)?;
    if !MEDIA_TARGET_KINDS.contains(&kind) {
        return None;
    }
    let (id, version) = crate::marketplace_package_identity(entry)?;
    Some(MediaTarget {
        kind: kind.into(),
        id: id.into(),
        version: version.into(),
    })
}

/// Every `(repository, tag)` release an entry's archives (and its plugin
/// members' archives) are assets of: the releases its media may live in.
pub(super) fn entry_releases(entry: &Value) -> Vec<(String, String)> {
    let mut releases = Vec::new();
    collect_releases(entry, &mut releases);
    releases.sort();
    releases.dedup();
    releases
}

fn collect_releases(value: &Value, releases: &mut Vec<(String, String)>) {
    match value {
        Value::Object(object) => {
            for (key, value) in object {
                match (key.as_str(), value) {
                    ("archive", Value::String(url)) => {
                        if let Some(asset) =
                            crate::release_archive::parse_github_release_asset_url(url, |_| true)
                        {
                            releases.push((asset.repository, asset.tag));
                        }
                    }
                    _ => collect_releases(value, releases),
                }
            }
        }
        Value::Array(values) => values
            .iter()
            .for_each(|value| collect_releases(value, releases)),
        _ => {}
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Role {
    Icon,
    Gallery,
}

impl Role {
    fn max_bytes(self) -> u64 {
        match self {
            Self::Icon => MAX_ICON_BYTES,
            Self::Gallery => MAX_GALLERY_IMAGE_BYTES,
        }
    }
}

pub(super) fn parse_image(object: &Map<String, Value>, role: Role) -> Option<MediaImage> {
    let number = |key: &str| object.get(key).and_then(Value::as_u64);
    Some(MediaImage {
        url: object.get("url")?.as_str()?.into(),
        sha256: object.get("sha256")?.as_str()?.into(),
        size: number("size")?,
        media_type: MediaType::parse(object.get("media_type")?.as_str()?)?,
        width: u32::try_from(number("width")?).ok()?,
        height: u32::try_from(number("height")?).ok()?,
        caption: match role {
            Role::Icon => None,
            Role::Gallery => object
                .get("caption")
                .and_then(Value::as_str)
                .map(str::to_owned),
        },
    })
}

/// Why an image's known fields are unusable, if they are. Field-level only:
/// whether the object may carry other fields is the caller's rule.
pub(super) fn image_problem(
    object: &Map<String, Value>,
    role: Role,
    releases: &[(String, String)],
) -> Option<&'static str> {
    let Some(media_type) = object
        .get("media_type")
        .and_then(Value::as_str)
        .and_then(MediaType::parse)
    else {
        return Some("media_type must be image/png, image/jpeg or image/webp");
    };
    let Some(url) = object.get("url").and_then(Value::as_str) else {
        return Some("url must be a string");
    };
    let Some(asset) = super::media_release_asset(url, media_type) else {
        return Some("url must be a canonical GitHub release asset named for its media_type");
    };
    if !releases.contains(&(asset.repository, asset.tag)) {
        return Some("url must be an asset of the release holding the entry's archives");
    }
    if !object
        .get("sha256")
        .and_then(Value::as_str)
        .is_some_and(crate::digest::is_lower_sha256)
    {
        return Some("sha256 must be lowercase SHA256");
    }
    if !object
        .get("size")
        .and_then(Value::as_u64)
        .is_some_and(|size| (1..=role.max_bytes()).contains(&size))
    {
        return Some("size is out of bounds");
    }
    let dimension = |key| {
        object
            .get(key)
            .and_then(Value::as_u64)
            .filter(|value| (1..=u64::from(MAX_DIMENSION)).contains(value))
    };
    let (Some(width), Some(height)) = (dimension("width"), dimension("height")) else {
        return Some("width and height must be between 1 and 8192");
    };
    let icon_bounds = u64::from(MIN_ICON_DIMENSION)..=u64::from(MAX_ICON_DIMENSION);
    if role == Role::Icon && (width != height || !icon_bounds.contains(&width)) {
        return Some("icon must be square, between 64 and 2048 pixels");
    }
    if role == Role::Gallery
        && object
            .get("caption")
            .is_some_and(|caption| !valid_caption(caption))
    {
        return Some("caption must be 1 to 160 printable characters");
    }
    None
}

fn valid_caption(caption: &Value) -> bool {
    caption.as_str().is_some_and(|text| {
        !text.trim().is_empty()
            && text.chars().count() <= MAX_CAPTION_CHARS
            && !text.chars().any(char::is_control)
    })
}
