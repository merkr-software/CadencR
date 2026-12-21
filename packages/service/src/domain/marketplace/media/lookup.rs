//! Which signed image a request names, from the mixed catalogs this service
//! has verified: the shared marketplace catalog and the provider catalog,
//! which has its own feed and cache. An image request reads what is already
//! verified; it reaches the network only for a catalog not loaded yet.
use super::not_found;
use crate::domain::agents::providers::installed::managed::{
    catalog::cached_verified, installer::ManagedStorage, service::ManagedProviderService,
    trust::pinned_index_trust_store, SignedProviderCatalog,
};
use crate::domain::marketplace::catalog;
use crate::error::AppError;
use cadencr_registry_core::{MediaImage, MediaSlot, MediaTarget};
use serde_json::Value;
use std::future::Future;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Source {
    Marketplace,
    Providers,
}

/// What one catalog says about the image.
#[derive(Debug, PartialEq, Eq)]
enum Lookup {
    Found(MediaImage),
    /// The catalog is verified, can sign media, and signs no such image.
    Absent,
    /// The catalog is verified but predates listing media (a legacy
    /// provider catalog): it says nothing about any image, and acquiring it
    /// again would not change that.
    Unsigned(String),
    /// No verified catalog is at hand, and why.
    Unloaded(String),
}

/// Why no catalog signs the image: whether one that can sign media was
/// verified, and what kept the others from answering.
#[derive(Debug, Default, PartialEq, Eq)]
struct Miss {
    verified: bool,
    problems: Vec<String>,
}

/// The signed image `slot` of `listing`.
pub(super) async fn signed_image(
    listing: &MediaTarget,
    slot: MediaSlot,
) -> Result<MediaImage, AppError> {
    resolve(sources(&listing.kind), |source, acquire| {
        look_up(source, listing, slot, acquire)
    })
    .await
    .map_err(|miss| missing(listing, slot, miss.verified, &miss.problems))
}

/// Ask every source in `order` what it already holds, then acquire exactly
/// the sources that held nothing: another catalog's answer never stands in
/// for a catalog that was not loaded.
async fn resolve<F, Fut>(order: [Source; 2], mut look_up: F) -> Result<MediaImage, Miss>
where
    F: FnMut(Source, bool) -> Fut,
    Fut: Future<Output = Lookup>,
{
    let mut miss = Miss::default();
    let mut unloaded = Vec::new();
    for source in order {
        match look_up(source, false).await {
            Lookup::Found(image) => return Ok(image),
            Lookup::Absent => miss.verified = true,
            Lookup::Unsigned(problem) => miss.problems.push(problem),
            Lookup::Unloaded(_) => unloaded.push(source),
        }
    }
    for source in unloaded {
        match look_up(source, true).await {
            Lookup::Found(image) => return Ok(image),
            Lookup::Absent => miss.verified = true,
            Lookup::Unsigned(problem) | Lookup::Unloaded(problem) => miss.problems.push(problem),
        }
    }
    Err(miss)
}

/// Where a listing of `kind` is shown from first: providers list from the
/// provider catalog, every other kind from the shared one.
fn sources(kind: &str) -> [Source; 2] {
    if kind == "provider" {
        [Source::Providers, Source::Marketplace]
    } else {
        [Source::Marketplace, Source::Providers]
    }
}

async fn look_up(source: Source, listing: &MediaTarget, slot: MediaSlot, acquire: bool) -> Lookup {
    match (source, acquire) {
        (Source::Marketplace, false) => match catalog::cached_catalog().await {
            Ok(Some(index)) => find(&index.signed.packages, listing, slot),
            Ok(None) => Lookup::Unloaded("the marketplace catalog has not been fetched yet".into()),
            Err(error) => Lookup::Unloaded(error.to_string()),
        },
        (Source::Marketplace, true) => {
            let response = catalog::acquire_catalog(false).await;
            match &response.index {
                Some(index) => find(&index.signed.packages, listing, slot),
                None => Lookup::Unloaded(
                    response
                        .error
                        .unwrap_or_else(|| "the marketplace catalog is unavailable".into()),
                ),
            }
        }
        (Source::Providers, false) => held_providers(listing, slot).await,
        (Source::Providers, true) => match ManagedProviderService::production() {
            Ok(service) => {
                let response = service.catalog(false).await;
                match &response.index {
                    Some(index) => find_provider(index, listing, slot),
                    None => Lookup::Unloaded(
                        response
                            .error
                            .unwrap_or_else(|| "the provider catalog is unavailable".into()),
                    ),
                }
            }
            Err(error) => Lookup::Unloaded(error.to_string()),
        },
    }
}

/// The verified cached provider catalog; a memo miss reads and verifies a
/// catalog-sized file, so off the async worker.
async fn held_providers(listing: &MediaTarget, slot: MediaSlot) -> Lookup {
    let (path, trust) = (
        ManagedStorage::production().catalog_cache_path(),
        pinned_index_trust_store(),
    );
    let listing = listing.clone();
    let found = tokio::task::spawn_blocking(move || {
        cached_verified(&path, &trust)
            .map(|verified| find_provider(verified.envelope(), &listing, slot))
    })
    .await;
    match found {
        Ok(Ok(lookup)) => lookup,
        Ok(Err(error)) => Lookup::Unloaded(error.message),
        Err(error) => Lookup::Unloaded(format!("provider catalog read failed: {error}")),
    }
}

/// Only a mixed (schema-2) provider catalog can sign media.
fn find_provider(index: &SignedProviderCatalog, listing: &MediaTarget, slot: MediaSlot) -> Lookup {
    match index {
        SignedProviderCatalog::Mixed(index) => find(&index.signed.packages, listing, slot),
        SignedProviderCatalog::Legacy(_) => {
            Lookup::Unsigned("the provider catalog predates listing media".into())
        }
    }
}

fn find(packages: &[Value], listing: &MediaTarget, slot: MediaSlot) -> Lookup {
    cadencr_registry_core::listing_media(packages, listing)
        .and_then(|media| media.image(slot).cloned())
        .map_or(Lookup::Absent, Lookup::Found)
}

fn missing(
    listing: &MediaTarget,
    slot: MediaSlot,
    verified: bool,
    problems: &[String],
) -> AppError {
    let slot = slot.name();
    if verified {
        not_found(format!(
            "marketplace media: the verified catalog signs no {slot} image for {listing}"
        ))
    } else {
        not_found(format!(
            "marketplace media: no verified catalog is available for {listing}'s {slot} image: {}",
            problems.join("; ")
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The test catalog's theme, released with media, then its media entry.
    fn packages() -> Vec<Value> {
        let (index, _) = catalog::tests::signed();
        let theme = index.signed.packages[0].clone();
        let release = "https://github.com/acme/themes/releases/download/v1";
        let image = |name: &str, width: u32, height: u32| {
            json!({"url": format!("{release}/{name}"), "sha256": "a".repeat(64), "size": 2048,
                "media_type": "image/png", "width": width, "height": height})
        };
        let mut unusable = image("media-gallery-1.png", 1600, 1000);
        unusable["media_type"] = json!("image/avif");
        let media = json!({"icon": image("media-icon.png", 512, 512),
            "gallery": [unusable, image("media-gallery-2.png", 1600, 1000)]});
        let entry = cadencr_registry_core::media_entry(&theme, &media).unwrap();
        vec![theme, entry]
    }
    fn listing(kind: &str, id: &str, version: &str) -> MediaTarget {
        MediaTarget {
            kind: kind.into(),
            id: id.into(),
            version: version.into(),
        }
    }

    #[test]
    fn a_signed_slot_resolves_to_its_image_and_nothing_else_does() {
        let packages = packages();
        let midnight = listing("theme", "midnight", "1.0.0");
        let Lookup::Found(icon) = find(&packages, &midnight, MediaSlot::Icon) else {
            panic!("the icon is signed");
        };
        assert!(icon.url.ends_with("/media-icon.png"));
        let Lookup::Found(second) = find(&packages, &midnight, MediaSlot::Gallery(2)) else {
            panic!("gallery-2 keeps its signed position");
        };
        assert!(second.url.ends_with("/media-gallery-2.png"));
        // A dropped image never renumbers the others, and absent slots are absent.
        for slot in [MediaSlot::Gallery(1), MediaSlot::Gallery(3)] {
            assert_eq!(find(&packages, &midnight, slot), Lookup::Absent);
        }
        for other in [
            listing("theme", "midnight", "2.0.0"),
            listing("theme", "ember", "1.0.0"),
            listing("tab", "midnight", "1.0.0"),
        ] {
            assert_eq!(find(&packages, &other, MediaSlot::Icon), Lookup::Absent);
        }
        let mixed = SignedProviderCatalog::Mixed({
            let (mut index, _) = catalog::tests::signed();
            index.signed.packages = packages;
            index
        });
        assert!(matches!(
            find_provider(&mixed, &midnight, MediaSlot::Icon),
            Lookup::Found(_)
        ));
    }

    /// Resolve with scripted answers, recording every `(source, acquire)` asked.
    async fn scripted(
        order: [Source; 2],
        answer: impl Fn(Source, bool) -> Lookup,
    ) -> (Result<MediaImage, Miss>, Vec<(Source, bool)>) {
        let asked = std::sync::Mutex::new(Vec::new());
        let result = resolve(order, |source, acquire| {
            asked.lock().unwrap().push((source, acquire));
            std::future::ready(answer(source, acquire))
        })
        .await;
        (result, asked.into_inner().unwrap())
    }

    #[tokio::test]
    async fn every_unloaded_catalog_is_acquired_whatever_the_others_say() {
        use Source::{Marketplace, Providers};
        let Lookup::Found(icon) = find(
            &packages(),
            &listing("theme", "midnight", "1.0.0"),
            MediaSlot::Icon,
        ) else {
            panic!("the icon is signed");
        };
        // The provider catalog is loaded and signs nothing for a theme; the
        // marketplace catalog's cache expired: it is acquired, and answers.
        let (found, asked) = scripted([Marketplace, Providers], |source, acquire| {
            match (source, acquire) {
                (Marketplace, false) => Lookup::Unloaded("expired".into()),
                (Marketplace, true) => Lookup::Found(icon.clone()),
                (Providers, _) => Lookup::Absent,
            }
        })
        .await;
        assert_eq!(found, Ok(icon.clone()));
        assert_eq!(
            asked,
            [
                (Marketplace, false),
                (Providers, false),
                (Marketplace, true)
            ]
        );
        // Loaded catalogs are never acquired again.
        let (miss, asked) = scripted([Marketplace, Providers], |_, _| Lookup::Absent).await;
        assert_eq!(
            miss.unwrap_err(),
            Miss {
                verified: true,
                problems: Vec::new()
            }
        );
        assert_eq!(asked, [(Marketplace, false), (Providers, false)]);
        // A legacy provider catalog is neither an answer nor acquired again.
        let (miss, asked) = scripted([Providers, Marketplace], |source, _| match source {
            Providers => Lookup::Unsigned("legacy".into()),
            Marketplace => Lookup::Unloaded("offline".into()),
        })
        .await;
        assert_eq!(
            miss.unwrap_err(),
            Miss {
                verified: false,
                problems: vec!["legacy".into(), "offline".into()]
            }
        );
        assert_eq!(
            asked,
            [
                (Providers, false),
                (Marketplace, false),
                (Marketplace, true)
            ]
        );
    }

    #[test]
    fn a_legacy_provider_catalog_signs_nothing() {
        let legacy = SignedProviderCatalog::Legacy(
            serde_json::from_str(include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../service/tests/fixtures/managed_provider_index/v1/valid.json"
            )))
            .unwrap(),
        );
        assert!(matches!(
            find_provider(&legacy, &listing("provider", "x", "1.0.0"), MediaSlot::Icon),
            Lookup::Unsigned(_)
        ));
    }

    #[test]
    fn providers_look_in_their_own_catalog_first() {
        assert_eq!(
            sources("provider"),
            [Source::Providers, Source::Marketplace]
        );
        assert_eq!(sources("theme"), [Source::Marketplace, Source::Providers]);
    }

    #[test]
    fn a_miss_says_whether_a_catalog_was_verified() {
        let midnight = listing("theme", "midnight", "1.0.0");
        let absent = missing(&midnight, MediaSlot::Gallery(3), true, &[]);
        let unloaded = missing(
            &midnight,
            MediaSlot::Icon,
            false,
            &["offline".into(), "not fetched".into()],
        );
        for (error, expected) in [
            (absent, "signs no gallery-3 image for theme midnight@1.0.0"),
            (unloaded, "icon image: offline; not fetched"),
        ] {
            let AppError::Coded { code, message, .. } = error else {
                panic!("expected a coded error");
            };
            assert_eq!(code, "MARKETPLACE_MEDIA_NOT_FOUND");
            assert!(message.contains(expected), "{message}");
        }
    }

    #[tokio::test]
    async fn without_any_catalog_an_image_is_not_found() {
        if catalog_sources_configured() {
            return;
        }
        let error = signed_image(&listing("theme", "midnight", "1.0.0"), MediaSlot::Icon)
            .await
            .unwrap_err();
        let AppError::Coded { code, message, .. } = error else {
            panic!("expected a coded error");
        };
        assert_eq!(code, "MARKETPLACE_MEDIA_NOT_FOUND");
        assert!(message.contains("no verified catalog"), "{message}");
    }
    /// A build that pins catalog sources would reach the network here.
    fn catalog_sources_configured() -> bool {
        option_env!("CADENCR_MANAGED_THEME_INDEX_URL").is_some_and(|url| !url.is_empty())
            || crate::domain::agents::providers::installed::managed::catalog::pinned_catalog_url()
                .is_some()
    }
}
