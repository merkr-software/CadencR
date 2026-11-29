//! Where listing media sits in a catalog being assembled: each media entry
//! right after the top-level entry it describes, never on its own.
use super::{is_media_entry, target_of, MediaTarget, MEDIA_KIND};
use crate::index::compare_packages;
use crate::RegistryError;
use serde_json::Value;

/// The target a media entry declares (`package.media.target`), if well formed.
pub(crate) fn declared_target(entry: &Value) -> Option<MediaTarget> {
    let target = entry.pointer("/package/media/target")?;
    serde_json::from_value(target.clone()).ok()
}

/// The immutable publication key of a media entry: its own namespace
/// (`media:<kind>:<id>`, version), so it never collides with the entry it
/// describes.
pub(crate) fn media_key(entry: &Value) -> Option<(String, String)> {
    let target = declared_target(entry)?;
    Some((
        format!("{MEDIA_KIND}:{}:{}", target.kind, target.id),
        target.version,
    ))
}

/// Sort a catalog being published: top-level entries by id and version,
/// each media entry immediately after the entry it names. A media entry
/// naming no entry of the catalog, or a second media entry for the same
/// entry, is refused.
pub(crate) fn sort_packages(packages: Vec<Value>) -> Result<Vec<Value>, RegistryError> {
    let (media, mut entries): (Vec<Value>, Vec<Value>) =
        packages.into_iter().partition(is_media_entry);
    entries.sort_by(compare_packages);
    let mut placed: Vec<Option<Value>> = vec![None; entries.len()];
    for entry in media {
        let target = declared_target(&entry)
            .ok_or_else(|| RegistryError::single("listing media must name its target entry"))?;
        let label = target.to_string();
        let position = entries
            .iter()
            .position(|candidate| target_of(candidate).as_ref() == Some(&target))
            .ok_or_else(|| {
                RegistryError::single(format!(
                    "listing media for {label} has no catalog entry to follow"
                ))
            })?;
        if placed[position].replace(entry).is_some() {
            return Err(RegistryError::single(format!(
                "catalog carries more than one listing media for {label}"
            )));
        }
    }
    let mut sorted = Vec::with_capacity(entries.len() + placed.iter().flatten().count());
    for (entry, media) in entries.into_iter().zip(placed) {
        sorted.push(entry);
        sorted.extend(media);
    }
    Ok(sorted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn theme(id: &str, version: &str) -> Value {
        let mut theme = crate::marketplace::tests::theme();
        theme["package"]["theme"]["id"] = json!(id);
        theme["package"]["theme"]["version"] = json!(version);
        theme
    }

    fn media(id: &str, version: &str) -> Value {
        json!({"kind":"media","package":{"media":{
            "target":{"kind":"theme","id":id,"version":version}}}})
    }

    fn order(packages: &[Value]) -> Vec<String> {
        packages
            .iter()
            .map(|entry| match declared_target(entry) {
                Some(target) => format!("media:{}@{}", target.id, target.version),
                None => {
                    let (id, version) = crate::package::identity(entry).unwrap();
                    format!("{id}@{version}")
                }
            })
            .collect()
    }

    #[test]
    fn media_follows_its_entry_whatever_the_input_order() {
        let sorted = sort_packages(vec![
            media("zeta", "1.0.0"),
            theme("zeta", "1.0.0"),
            media("alpha", "2.0.0"),
            theme("alpha", "2.0.0"),
            theme("alpha", "1.0.0"),
        ])
        .unwrap();
        assert_eq!(
            order(&sorted),
            [
                "alpha@1.0.0",
                "alpha@2.0.0",
                "media:alpha@2.0.0",
                "zeta@1.0.0",
                "media:zeta@1.0.0"
            ]
        );
        assert_eq!(
            media_key(&sorted[2]),
            Some(("media:theme:alpha".into(), "2.0.0".into()))
        );
    }

    #[test]
    fn orphan_duplicate_and_targetless_media_are_refused() {
        let orphan = sort_packages(vec![theme("alpha", "1.0.0"), media("alpha", "2.0.0")]);
        assert!(orphan.unwrap_err().to_string().contains("no catalog entry"));
        let duplicate = sort_packages(vec![
            theme("alpha", "1.0.0"),
            media("alpha", "1.0.0"),
            media("alpha", "1.0.0"),
        ]);
        assert!(duplicate.unwrap_err().to_string().contains("more than one"));
        let mut wrong_kind = media("alpha", "1.0.0");
        wrong_kind["package"]["media"]["target"]["kind"] = json!("tab");
        assert!(sort_packages(vec![theme("alpha", "1.0.0"), wrong_kind]).is_err());
        let targetless = json!({"kind":"media","package":{"media":{}}});
        assert!(sort_packages(vec![theme("alpha", "1.0.0"), targetless]).is_err());
        assert_eq!(media_key(&json!({"kind":"media"})), None);
    }
}
