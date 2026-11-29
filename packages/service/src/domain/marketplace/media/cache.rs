//! Verified listing-media images on disk, by digest:
//! `<marketplace storage root>/.media/<sha256>.<ext>`, owner-only like every
//! marketplace file. Every read verifies the bytes against their signed image
//! again (so a write is never synced to disk: a copy lost or torn by a crash
//! is discarded and downloaded again), concurrent requests for one image
//! share one download, and the least recently used images go once the cache
//! outgrows its budget.
use super::unavailable;
use crate::domain::marketplace::storage;
use crate::error::AppError;
use crate::shared::singleflight::Singleflight;
use axum::body::Bytes;
use cadencr_registry_core::MediaImage;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

/// The cache directory under the storage root. Theme ids, which name the
/// root's other directories, cannot start with a dot.
const DIRECTORY: &str = ".media";
/// What the cache may hold before the least recently used images go.
const BUDGET_BYTES: u64 = 128 * 1024 * 1024;
/// A read renews an image's timestamp (its place in the LRU order) once it
/// is this old, rather than writing metadata on every read.
const RENEW_AFTER: Duration = Duration::from_secs(60 * 60);
/// A temporary file this old was left by an interrupted write.
const STALE_TEMPORARY: Duration = Duration::from_secs(60 * 60);

type Flights = Singleflight<(PathBuf, String), Result<Bytes, AppError>>;
fn flights() -> &'static Flights {
    static FLIGHTS: OnceLock<Flights> = OnceLock::new();
    FLIGHTS.get_or_init(Flights::new)
}

/// The verified bytes of `image`, from the cache under `root` or else from
/// `fetch(url, signed size)`, which then fill the cache.
///
/// The flight runs on a task of its own: a requester that goes away (the
/// renderer aborts an image scrolled out of view) leaves the download to
/// finish and fill the cache rather than wasting it.
pub(super) async fn verified_bytes<F, Fut>(
    root: PathBuf,
    image: &MediaImage,
    fetch: F,
) -> Result<Bytes, AppError>
where
    F: Fn(String, usize) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Vec<u8>, AppError>> + Send + 'static,
{
    let key = (root.clone(), identity(image));
    let image = image.clone();
    tokio::spawn(async move {
        flights()
            .run(key, || load(root.clone(), image.clone(), &fetch))
            .await
    })
    .await
    .map_err(|error| AppError::internal(format!("marketplace media task failed: {error}")))?
}

/// Everything signed about the bytes: two images sharing one flight verify
/// against the same claims.
fn identity(image: &MediaImage) -> String {
    format!(
        "{}:{}:{}:{}x{}",
        image.sha256,
        image.media_type.as_str(),
        image.size,
        image.width,
        image.height
    )
}

async fn load<F, Fut>(root: PathBuf, image: MediaImage, fetch: &F) -> Result<Bytes, AppError>
where
    F: Fn(String, usize) -> Fut,
    Fut: Future<Output = Result<Vec<u8>, AppError>>,
{
    let cached = {
        let image = image.clone();
        worker(root.clone(), move || read(&directory(), &image)).await?
    };
    if let Some(bytes) = cached {
        return Ok(bytes);
    }
    let bytes = fetch(image.url.clone(), signed_size(&image)?)
        .await
        .map_err(|error| {
            unavailable(format!(
                "marketplace media {} could not be downloaded: {error}",
                image.url
            ))
        })?;
    // Hashing up to 8 MiB and writing it belong off the async worker.
    worker(root, move || {
        cadencr_registry_core::verify_media_bytes(&bytes, &image).map_err(|error| {
            unavailable(format!(
                "marketplace media {} does not match its signed image: {error}",
                image.url
            ))
        })?;
        let bytes = Bytes::from(bytes);
        store(&directory(), &image, &bytes)?;
        Ok(bytes)
    })
    .await
}

async fn worker<T: Send + 'static>(
    root: PathBuf,
    operation: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(move || storage::with_root(root, operation))
        .await
        .map_err(|error| AppError::internal(format!("marketplace media task failed: {error}")))?
}

fn directory() -> PathBuf {
    storage::root().join(DIRECTORY)
}

fn file_name(image: &MediaImage) -> Result<String, AppError> {
    let digest = image.sha256.as_str();
    if !cadencr_registry_core::is_lower_sha256(digest) {
        return Err(unavailable(format!(
            "marketplace media {} has no lowercase SHA-256",
            image.url
        )));
    }
    Ok(format!("{digest}.{}", image.media_type.extension()))
}

fn signed_size(image: &MediaImage) -> Result<usize, AppError> {
    usize::try_from(image.size)
        .map_err(|_| unavailable(format!("marketplace media {} is too large", image.url)))
}

fn failure(path: &Path) -> impl Fn(std::io::Error) -> AppError + '_ {
    move |error| storage::unsafe_path(path, &error.to_string())
}

/// The cached bytes of `image`, if a private copy still matches it. A copy
/// that does not (altered, truncated, replaced by a link) is discarded, so
/// the caller downloads the image again.
fn read(dir: &Path, image: &MediaImage) -> Result<Option<Bytes>, AppError> {
    storage::secure(dir)?;
    let path = dir.join(file_name(image)?);
    let metadata = match std::fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(failure(&path)(error)),
    };
    let checked = storage::regular(&path, signed_size(image)?).and_then(|bytes| {
        cadencr_registry_core::verify_media_bytes(&bytes, image)
            .map(|()| bytes)
            .map_err(|error| storage::unsafe_path(&path, &error.to_string()))
    });
    match checked {
        Ok(bytes) => {
            renew(&path, &metadata)?;
            Ok(Some(Bytes::from(bytes)))
        }
        Err(error) => {
            tracing::warn!(
                target: "cadencr::marketplace",
                %error,
                "discarding a cached media image that no longer verifies"
            );
            remove(&path)?;
            Ok(None)
        }
    }
}

/// Move a read image to the recent end of the LRU order. An image another
/// request evicted meanwhile has nothing left to renew: its verified bytes
/// are already read.
fn renew(path: &Path, metadata: &std::fs::Metadata) -> Result<(), AppError> {
    let now = SystemTime::now();
    let modified = metadata.modified().map_err(failure(path))?;
    if now
        .duration_since(modified)
        .is_ok_and(|age| age < RENEW_AFTER)
    {
        return Ok(());
    }
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    match options.open(path).and_then(|file| file.set_modified(now)) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(failure(path)),
    }
}

fn remove(path: &Path) -> Result<(), AppError> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(failure(path)(error)),
        _ => Ok(()),
    }
}

/// Write verified bytes under their digest, then keep the cache in budget.
fn store(dir: &Path, image: &MediaImage, bytes: &[u8]) -> Result<(), AppError> {
    storage::secure(dir)?;
    let name = file_name(image)?;
    let path = dir.join(&name);
    let temporary = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4()));
    if let Err(error) =
        write_new(&temporary, bytes).and_then(|()| std::fs::rename(&temporary, &path))
    {
        crate::shared::discard::cleanup(
            std::fs::remove_file(&temporary),
            "remove a temporary media image",
        );
        return Err(failure(&path)(error));
    }
    evict(dir, &path, BUDGET_BYTES)
}

fn write_new(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    options.open(path)?.write_all(bytes)
}

/// Remove the least recently used images until the cache fits `budget`,
/// never `keep` (the image just stored), and any temporary file an
/// interrupted write left behind.
fn evict(dir: &Path, keep: &Path, budget: u64) -> Result<(), AppError> {
    let now = SystemTime::now();
    let mut images = Vec::new();
    let mut total = 0u64;
    for entry in std::fs::read_dir(dir).map_err(failure(dir))? {
        let entry = entry.map_err(failure(dir))?;
        let path = entry.path();
        // Another request may evict the same file meanwhile.
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(failure(&path)(error)),
        };
        if !metadata.is_file() {
            continue;
        }
        let modified = metadata.modified().map_err(failure(&path))?;
        if entry.file_name().to_string_lossy().starts_with('.') {
            if now
                .duration_since(modified)
                .is_ok_and(|age| age > STALE_TEMPORARY)
            {
                remove(&path)?;
            }
            continue;
        }
        total = total.saturating_add(metadata.len());
        images.push((modified, path, metadata.len()));
    }
    images.sort();
    for (_, path, len) in images {
        if total <= budget {
            break;
        }
        if path != keep {
            remove(&path)?;
            total = total.saturating_sub(len);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use cadencr_registry_core::MediaType;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// A complete PNG whose image data is `padding` + 1 bytes.
    fn png(width: u32, height: u32, padding: usize) -> Vec<u8> {
        cadencr_plugin_core::raster::test_support::png_with_data(width, height, padding + 1)
    }
    fn signed(bytes: &[u8]) -> MediaImage {
        MediaImage {
            url: "https://github.com/acme/themes/releases/download/v1/media-icon.png".into(),
            sha256: storage::digest(bytes),
            size: bytes.len() as u64,
            media_type: MediaType::Png,
            width: 512,
            height: 512,
            caption: None,
        }
    }
    fn private_root() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            std::fs::set_permissions(temp.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let root = temp.path().join("managed-themes");
        (temp, root)
    }
    type Download = std::pin::Pin<Box<dyn Future<Output = Result<Vec<u8>, AppError>> + Send>>;
    /// A download answering `bytes` after a short wait, counting its calls.
    fn answering(
        bytes: Vec<u8>,
        calls: &Arc<AtomicUsize>,
    ) -> impl Fn(String, usize) -> Download + Send + Sync + 'static {
        let calls = Arc::clone(calls);
        move |_url, limit| {
            calls.fetch_add(1, Ordering::SeqCst);
            let bytes = bytes.clone();
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(20)).await;
                assert!(bytes.len() <= limit, "fetches stay within the signed size");
                Ok(bytes)
            })
        }
    }
    fn cached_path(root: &Path, image: &MediaImage) -> PathBuf {
        root.join(DIRECTORY).join(file_name(image).unwrap())
    }
    fn code(error: AppError) -> &'static str {
        match error {
            AppError::Coded { code, .. } => code,
            other => panic!("expected a coded error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_miss_downloads_verifies_and_stores_privately_then_hits_read_the_disk() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 16);
        let image = signed(&bytes);
        let calls = Arc::new(AtomicUsize::new(0));
        for _ in 0..3 {
            let served = verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
                .await
                .unwrap();
            assert_eq!(served, bytes);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let path = cached_path(&root, &image);
        assert!(path.ends_with(format!(".media/{}.png", image.sha256)));
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(path.parent().unwrap()), 0o700);
        }
    }

    #[tokio::test]
    async fn concurrent_requests_for_one_image_share_one_download() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 0);
        let image = signed(&bytes);
        let calls = Arc::new(AtomicUsize::new(0));
        let request = || verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls));
        let results = futures::future::join_all((0..8).map(|_| request())).await;
        assert!(results
            .iter()
            .all(|served| served.as_ref().unwrap() == &bytes));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn an_abandoned_request_still_fills_the_cache() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 32);
        let image = signed(&bytes);
        let calls = Arc::new(AtomicUsize::new(0));
        let abandoned = tokio::time::timeout(
            Duration::from_millis(1),
            verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls)),
        )
        .await;
        assert!(abandoned.is_err(), "the requester went away mid-download");
        let path = cached_path(&root, &image);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while !path.exists() {
            assert!(
                tokio::time::Instant::now() < deadline,
                "the download finished"
            );
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        let served = verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
            .await
            .unwrap();
        assert_eq!(served, bytes);
        assert_eq!(calls.load(Ordering::SeqCst), 1, "never downloaded twice");
    }

    #[test]
    fn renewing_an_image_evicted_meanwhile_is_no_failure() {
        let (temp, _) = private_root();
        let path = temp.path().join("gone.png");
        std::fs::write(&path, b"x").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(SystemTime::now() - 2 * RENEW_AFTER)
            .unwrap();
        let metadata = std::fs::symlink_metadata(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        renew(&path, &metadata).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(temp.path().join("elsewhere"), &path).unwrap();
            let error = renew(&path, &metadata).unwrap_err();
            assert_eq!(
                code(error),
                "MARKETPLACE_STORAGE_INVALID",
                "other errors still surface"
            );
        }
    }

    #[tokio::test]
    async fn a_cached_copy_that_no_longer_verifies_is_discarded_and_downloaded_again() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 8);
        let image = signed(&bytes);
        let calls = Arc::new(AtomicUsize::new(0));
        verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
            .await
            .unwrap();
        let path = cached_path(&root, &image);
        let mut poisoned = bytes.clone();
        *poisoned.last_mut().unwrap() = 1;
        std::fs::write(&path, &poisoned).unwrap();
        let served = verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
            .await
            .unwrap();
        assert_eq!(served, bytes, "the poisoned copy is never served");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        #[cfg(unix)]
        {
            let elsewhere = root.join("elsewhere.png");
            std::fs::write(&elsewhere, &bytes).unwrap();
            std::fs::remove_file(&path).unwrap();
            std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
            verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
                .await
                .unwrap();
            assert_eq!(
                calls.load(Ordering::SeqCst),
                3,
                "a link is not a cached copy"
            );
            assert!(!std::fs::symlink_metadata(&path).unwrap().is_symlink());
        }
    }

    #[tokio::test]
    async fn bytes_that_do_not_match_their_signed_image_are_refused_and_never_cached() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 4);
        let calls = Arc::new(AtomicUsize::new(0));
        let mut wrong_dimensions = signed(&bytes);
        wrong_dimensions.width = 256;
        let mut wrong_type = signed(&bytes);
        wrong_type.media_type = MediaType::Webp;
        let mut wrong_digest = signed(&bytes);
        wrong_digest.sha256 = "b".repeat(64);
        for image in [wrong_dimensions, wrong_type, wrong_digest] {
            let error = verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
                .await
                .unwrap_err();
            assert_eq!(code(error), "MARKETPLACE_MEDIA_UNAVAILABLE");
            assert!(!cached_path(&root, &image).exists());
        }
        let offline = |_: String, _: usize| async {
            Err::<Vec<u8>, _>(crate::domain::marketplace::invalid("offline fixture"))
        };
        let error = verified_bytes(root.clone(), &signed(&bytes), offline)
            .await
            .unwrap_err();
        let AppError::Coded { code, message, .. } = error else {
            panic!("expected a coded error");
        };
        assert_eq!(code, "MARKETPLACE_MEDIA_UNAVAILABLE");
        assert!(
            message.contains("could not be downloaded: marketplace offline fixture"),
            "{message}"
        );
    }

    #[test]
    fn eviction_drops_the_least_recently_used_beyond_the_budget() {
        let (temp, _) = private_root();
        let dir = temp.path();
        let now = SystemTime::now();
        let file = |name: &str, len: usize, age_secs: u64| {
            let path = dir.join(name);
            std::fs::write(&path, vec![0; len]).unwrap();
            std::fs::File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(now - Duration::from_secs(age_secs))
                .unwrap();
            path
        };
        let oldest = file("a.png", 40, 300);
        let older = file("b.png", 40, 200);
        let recent = file("c.png", 40, 100);
        let kept = file("d.png", 40, 400);
        let fresh_temporary = file(".e.png.1.tmp", 1000, 10);
        let stale_temporary = file(".f.png.2.tmp", 1000, 7200);
        evict(dir, &kept, 100).unwrap();
        assert!(!oldest.exists() && !older.exists());
        assert!(
            recent.exists() && kept.exists(),
            "the stored image always stays"
        );
        assert!(
            fresh_temporary.exists(),
            "a write in progress is left alone"
        );
        assert!(!stale_temporary.exists());
        evict(dir, &kept, 1000).unwrap();
        assert!(recent.exists(), "within budget nothing goes");
    }

    #[tokio::test]
    async fn a_hit_renews_an_old_timestamp_so_eviction_spares_it() {
        let (_temp, root) = private_root();
        let bytes = png(512, 512, 2);
        let image = signed(&bytes);
        let calls = Arc::new(AtomicUsize::new(0));
        verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
            .await
            .unwrap();
        let path = cached_path(&root, &image);
        let old = SystemTime::now() - Duration::from_secs(3 * 60 * 60);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(old)
            .unwrap();
        verified_bytes(root.clone(), &image, answering(bytes.clone(), &calls))
            .await
            .unwrap();
        let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
        assert!(modified > old + Duration::from_secs(60 * 60));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
