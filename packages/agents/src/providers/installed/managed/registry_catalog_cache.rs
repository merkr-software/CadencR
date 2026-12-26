//! Independent signed channels have independent monotonic cache histories.
//! Historical receipts and the legacy cache are retained during client upgrades.
use std::path::{Path, PathBuf};

pub fn path(root: &Path, source: Option<&str>) -> PathBuf {
    let channel = |branch: &str| {
        source.is_some_and(|url| url.ends_with(&format!("/refs/heads/{branch}/managed-index.json")))
    };
    // The listing-media channel signs on its own timeline: sharing another
    // channel's high-water would refuse its catalogs as rollbacks.
    if channel(cadencr_registry_core::MEDIA_DISCOVERY_BRANCH) {
        return root.join("media-catalog.json");
    }
    // Source-less compatible clients still use the current channel, never the
    // legacy high-water/cache as an administrative admission fallback.
    let administrative = source.is_none() || channel("marketplace-v2-admin");
    root.join(if administrative {
        "administrative-catalog.json"
    } else {
        "catalog.json"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_legacy_cache_is_never_the_administrative_high_water_or_fallback() {
        let root = tempfile::tempdir().unwrap();
        let legacy = path(root.path(), Some("https://raw.githubusercontent.com/o/r/refs/heads/marketplace-v2/managed-index.json"));
        let administrative = path(root.path(), Some("https://raw.githubusercontent.com/o/r/refs/heads/marketplace-v2-admin/managed-index.json"));
        std::fs::write(&legacy, "later legacy generation").unwrap();
        assert_ne!(legacy, administrative);
        assert!(!administrative.exists());
        std::fs::write(&administrative, "earlier current administrative generation").unwrap();
        assert_eq!(
            std::fs::read_to_string(&legacy).unwrap(),
            "later legacy generation"
        );
        assert_eq!(path(root.path(), None), administrative);
    }

    #[test]
    fn the_listing_media_channel_keeps_its_own_history() {
        let root = tempfile::tempdir().unwrap();
        let url = |branch: &str| {
            format!("https://raw.githubusercontent.com/o/r/refs/heads/{branch}/managed-index.json")
        };
        let media = path(root.path(), Some(&url("marketplace-v2-media")));
        assert_eq!(media, root.path().join("media-catalog.json"));
        for other in ["marketplace-v2", "marketplace-v2-admin"] {
            assert_ne!(path(root.path(), Some(&url(other))), media);
        }
    }
}
