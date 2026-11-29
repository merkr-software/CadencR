//! Publication rules for listing media: closed shapes, exact placement and
//! strict images. Consumers never reject a catalog for media
//! ([`super::catalog_media`] drops what it cannot use).
use super::{entry_releases, image_problem, is_media_entry, target_of, MediaTarget, Role};
use super::{MAX_GALLERY_IMAGES, MEDIA_KIND};
use crate::diagnostics::Diagnostics;
use crate::package::reject_unknown;
use serde_json::{Map, Value};

const ICON_FIELDS: [&str; 6] = ["url", "sha256", "size", "media_type", "width", "height"];
const GALLERY_FIELDS: [&str; 7] = [
    "url",
    "sha256",
    "size",
    "media_type",
    "width",
    "height",
    "caption",
];

/// Every listing-media entry of a catalog being published: each directly
/// follows the top-level entry it describes (so at most one per entry), and
/// is closed and strict.
pub(crate) fn validate_catalog_media(packages: &[Value], errors: &mut Diagnostics) {
    for (position, entry) in packages.iter().enumerate() {
        if errors.is_full() {
            break;
        }
        if !is_media_entry(entry) {
            continue;
        }
        let label = format!("index.packages[{position}]");
        let target = position
            .checked_sub(1)
            .map(|previous| &packages[previous])
            .filter(|previous| !is_media_entry(previous));
        let Some(target) = target else {
            errors.push(format!(
                "{label} media must directly follow the entry it describes"
            ));
            continue;
        };
        validate_catalog_entry(entry, target, &label, errors);
    }
}

fn validate_catalog_entry(entry: &Value, target: &Value, label: &str, errors: &mut Diagnostics) {
    let Some(object) = entry.as_object() else {
        errors.push(format!("{label} must be an object"));
        return;
    };
    reject_unknown(object, &["kind", "package"], label, errors);
    let Some(package) = object.get("package").and_then(Value::as_object) else {
        errors.push(format!("{label}.package must be an object"));
        return;
    };
    reject_unknown(package, &[MEDIA_KIND], &format!("{label}.package"), errors);
    let label = format!("{label}.package.media");
    let Some(media) = package.get(MEDIA_KIND).and_then(Value::as_object) else {
        errors.push(format!("{label} must be an object"));
        return;
    };
    reject_unknown(media, &["target", "icon", "gallery"], &label, errors);
    let declared = media
        .get("target")
        .and_then(|target| serde_json::from_value::<MediaTarget>(target.clone()).ok());
    let closed = media
        .get("target")
        .and_then(Value::as_object)
        .is_some_and(|target| target.len() == 3);
    match target_of(target) {
        None => errors.push(format!("{label} follows an entry media cannot describe")),
        Some(expected) if !closed || declared.as_ref() != Some(&expected) => {
            errors.push(format!("{label}.target must name the preceding {expected}"))
        }
        Some(_) => validate_images(media, target, &label, errors),
    }
}

/// A schema-2 submission's optional `media`: `{icon?, gallery?}`, each image
/// an asset of the release holding the submitted package's archives.
pub(crate) fn validate_submission_media(submission: &Value, errors: &mut Diagnostics) {
    let Some(media) = submission.get("media") else {
        return;
    };
    let Some(object) = media.as_object() else {
        errors.push("media must be an object".into());
        return;
    };
    let package = submission.get("package").unwrap_or(&Value::Null);
    if target_of(package).is_none() {
        errors.push("media requires a schema-2 package it can describe".into());
        return;
    }
    reject_unknown(object, &["icon", "gallery"], "media", errors);
    validate_images(object, package, "media", errors);
}

fn validate_images(
    media: &Map<String, Value>,
    target: &Value,
    label: &str,
    errors: &mut Diagnostics,
) {
    if !media.contains_key("icon") && !media.contains_key("gallery") {
        errors.push(format!("{label} must declare an icon or a gallery"));
        return;
    }
    let releases = entry_releases(target);
    if let Some(icon) = media.get("icon") {
        validate_image(
            icon,
            Role::Icon,
            &releases,
            &format!("{label}.icon"),
            errors,
        );
    }
    let Some(gallery) = media.get("gallery") else {
        return;
    };
    match gallery.as_array() {
        Some(images) if (1..=MAX_GALLERY_IMAGES).contains(&images.len()) => {
            for (position, image) in images.iter().enumerate() {
                let label = format!("{label}.gallery[{position}]");
                validate_image(image, Role::Gallery, &releases, &label, errors);
            }
        }
        _ => errors.push(format!(
            "{label}.gallery must list 1 to {MAX_GALLERY_IMAGES} images"
        )),
    }
}

fn validate_image(
    image: &Value,
    role: Role,
    releases: &[(String, String)],
    label: &str,
    errors: &mut Diagnostics,
) {
    let Some(object) = image.as_object() else {
        errors.push(format!("{label} must be an object"));
        return;
    };
    let fields: &[&str] = match role {
        Role::Icon => &ICON_FIELDS,
        Role::Gallery => &GALLERY_FIELDS,
    };
    reject_unknown(object, fields, label, errors);
    if let Some(problem) = image_problem(object, role, releases) {
        errors.push(format!("{label}: {problem}"));
    }
}
