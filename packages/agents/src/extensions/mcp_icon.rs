//! `GET /api/agent-extensions/mcp/icon` — the bytes of an icon a registry
//! entry declares.
//!
//! The renderer runs under `img-src 'self' data: blob:`, so an `<img>` aimed at
//! the publisher's host is blocked; the service fetches the image instead.
//! Entries are published by anyone, so the address is untrusted: only public
//! HTTPS hosts are reached, anonymously, every redirect is checked again, and
//! the answer has to be an image by its content, whatever its headers say.
//!
//! Images are kept in `<cache>/mcp-icons/images/`, by address. One on disk
//! always answers at once; an old one is downloaded again behind the answer.
//!
//! Excluded from the OpenAPI `paths(...)` set, like the other byte routes.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use axum::extract::Query;
use axum::response::Response;
use reqwest::header::ACCEPT;
use reqwest::Url;
use serde::Deserialize;
use tokio::sync::Semaphore;

use crate::error::AppError;
use crate::shared::disk_cache;
use crate::shared::file_digest::sha256_hex;
use crate::shared::http_relay::{self, PinError, ReadError};
use crate::shared::image_file::{image_response, raster_mime};
use crate::shared::singleflight::Singleflight;
use cadencr_base::settings_store::dir::cache_sibling_dir;

/// Registry icons are 10 kB in the median and 360 kB at most in a sample of 60.
const MAX_ICON_BYTES: usize = 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
/// A page of the registry shows dozens of icons at once.
const MAX_CONCURRENT_ICONS: usize = 8;
/// An image older than this is downloaded again, behind the answer it gives.
const REFRESH_AFTER: Duration = Duration::from_secs(30 * 24 * 60 * 60);
/// Thousands of icons; the first downloaded go first.
const BUDGET_BYTES: u64 = 64 * 1024 * 1024;
static DOWNLOADS: Semaphore = Semaphore::const_new(MAX_CONCURRENT_ICONS);

#[derive(Debug, Deserialize)]
pub struct McpIconQuery {
    /// The icon's `src`, as the registry entry declares it.
    pub url: String,
}

pub async fn get_mcp_icon(Query(query): Query<McpIconQuery>) -> Result<Response, AppError> {
    let url = Url::parse(&query.url)
        .map_err(|error| AppError::BadRequest(format!("Unreadable icon URL: {error}")))?;
    let file = cache_sibling_dir("mcp-icons")
        .join("images")
        .join(sha256_hex(url.as_str().as_bytes()));
    let (bytes, mime) = cached_icon(file, move || fetch_icon(url.clone())).await?;
    image_response(bytes, mime)
}

type Icon = (Vec<u8>, &'static str);
type Flights = Singleflight<PathBuf, Result<Icon, AppError>>;
static FLIGHTS: LazyLock<Flights> = LazyLock::new(Flights::new);

/// The icon kept in `file`, or else the one `fetch` brings, then kept there.
async fn cached_icon<F, Fut>(file: PathBuf, fetch: F) -> Result<Icon, AppError>
where
    F: Fn() -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Vec<u8>, AppError>> + Send + 'static,
{
    let kept = read_icon(&file).await;
    if let Some((icon, Some(age))) = &kept {
        if *age < REFRESH_AFTER {
            return Ok(icon.clone());
        }
    }
    // Finished and kept even when the reader scrolls away.
    let download = tokio::spawn(async move {
        FLIGHTS
            .run(file.clone(), || download(file.clone(), fetch()))
            .await
    });
    match kept {
        // When the publisher moved its logo, the copy on disk stays.
        Some((icon, _)) => Ok(icon),
        None => download
            .await
            .map_err(|error| AppError::internal(format!("MCP icon task failed: {error}")))?,
    }
}

async fn download(
    file: PathBuf,
    fetch: impl Future<Output = Result<Vec<u8>, AppError>>,
) -> Result<Icon, AppError> {
    let bytes = fetch.await?;
    let mime = image_mime(&bytes)
        .ok_or_else(|| AppError::BadRequest("That address did not answer with an image".into()))?;
    let stored = tokio::task::spawn_blocking(move || {
        disk_cache::store(&file, &bytes, BUDGET_BYTES)
            .unwrap_or_else(|error| tracing::warn!(%error, "cannot keep an MCP icon on disk"));
        bytes
    });
    let bytes = stored
        .await
        .map_err(|error| AppError::internal(format!("MCP icon task failed: {error}")))?;
    Ok((bytes, mime))
}

/// The icon in `file` and its age, unknown when it is dated in the future.
async fn read_icon(file: &Path) -> Option<(Icon, Option<Duration>)> {
    let read = async {
        let bytes = tokio::fs::read(file).await?;
        let modified = tokio::fs::metadata(file).await?.modified()?;
        Ok::<_, std::io::Error>((bytes, modified))
    };
    let (bytes, modified) = match read.await {
        Ok(read) => read,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(%error, "cannot read a cached MCP icon");
            return None;
        }
    };
    let mime = image_mime(&bytes)?;
    Some(((bytes, mime), modified.elapsed().ok()))
}

async fn fetch_icon(start: Url) -> Result<Vec<u8>, AppError> {
    let _permit = DOWNLOADS
        .acquire()
        .await
        .expect("the icon semaphore is never closed");
    let mut url = start;
    for _ in 0..=MAX_REDIRECTS {
        ensure_https(&url)?;
        let builder = reqwest::Client::builder()
            .user_agent(concat!("Cadencr/", env!("CARGO_PKG_VERSION")))
            .timeout(FETCH_TIMEOUT);
        let response = http_relay::pinned_client(builder, &url, false)
            .await
            .map_err(|error| unreachable_host(&url, error))?
            .get(url.clone())
            .header(ACCEPT, "image/*")
            .send()
            .await
            .map_err(|error| {
                failed(
                    &url,
                    if error.is_timeout() {
                        "timed out"
                    } else {
                        "did not answer"
                    },
                )
            })?;
        let next = http_relay::redirect_target(&response, &url)
            .map_err(|reason| AppError::BadRequest(format!("The icon {reason}")))?;
        if let Some(next) = next {
            url = next;
            continue;
        }
        if !response.status().is_success() {
            return Err(failed(&url, &format!("answered {}", response.status())));
        }
        return http_relay::read_capped(response, MAX_ICON_BYTES)
            .await
            .map_err(|error| match error {
                ReadError::TooLarge => AppError::BadRequest("The icon is larger than 1 MB".into()),
                ReadError::Body(_) => failed(&url, "stopped answering"),
            });
    }
    Err(AppError::BadRequest("The icon kept redirecting".into()))
}

fn ensure_https(url: &Url) -> Result<(), AppError> {
    if url.scheme() == "https" && url.username().is_empty() && url.password().is_none() {
        return Ok(());
    }
    Err(AppError::BadRequest(
        "Icons are only loaded over HTTPS, from an address without credentials".into(),
    ))
}

fn failed(url: &Url, reason: &str) -> AppError {
    AppError::NotFound(format!(
        "Icon unavailable: {} {reason}",
        url.host_str().unwrap_or_default()
    ))
}

fn unreachable_host(url: &Url, error: PinError) -> AppError {
    match error {
        PinError::MissingHost => AppError::BadRequest("The icon URL has no host".into()),
        PinError::Private(_) => AppError::BadRequest(format!(
            "Icons are only loaded from public hosts, and {} is a private address",
            url.host_str().unwrap_or_default()
        )),
        PinError::Resolve(_) | PinError::NoAddress => failed(url, "could not be resolved"),
        PinError::Build(error) => AppError::internal(format!("Icon client setup failed: {error}")),
    }
}

/// The type the bytes themselves announce. Hosts mislabel images (GitHub's raw
/// files serve SVG as text), and an entry could point at anything.
fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    raster_mime(bytes).or_else(|| match bytes {
        [0, 0, 1, 0, ..] => Some("image/x-icon"),
        _ => is_svg(bytes).then_some("image/svg+xml"),
    })
}

/// An SVG document: its first element is `<svg>`. An HTML page embedding one
/// is not.
fn is_svg(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    let mut rest = text.trim_start_matches('\u{feff}').trim_start();
    loop {
        let end = if rest.starts_with("<!--") {
            "-->"
        } else if rest.starts_with("<?") {
            "?>"
        } else if rest
            .get(..9)
            .is_some_and(|head| head.eq_ignore_ascii_case("<!doctype"))
        {
            // An internal subset (`[ … ]`) holds `>` of its own.
            match (rest.find('['), rest.find('>')) {
                (Some(subset), Some(close)) if subset < close => "]>",
                _ => ">",
            }
        } else {
            return rest
                .strip_prefix("<svg")
                .is_some_and(|tail| tail.starts_with([' ', '\t', '\r', '\n', '>', '/']));
        };
        let Some(index) = rest.find(end) else {
            return false;
        };
        rest = rest[index + end.len()..].trim_start();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_type_comes_from_the_bytes() {
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\n...."), Some("image/png"));
        assert_eq!(image_mime(b"\xff\xd8\xff\xe0"), Some("image/jpeg"));
        assert_eq!(image_mime(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(image_mime(b"\0\0\x01\0\x01\0"), Some("image/x-icon"));
        assert_eq!(image_mime(b"{\"error\":true}"), None);
        assert_eq!(image_mime(b""), None);
    }

    #[test]
    fn only_an_svg_document_is_an_svg() {
        for svg in [
            "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            "\u{feff}<?xml version=\"1.0\"?>\n<!-- logo > -->\n<!DOCTYPE svg PUBLIC \"a\" \"b\">\n<svg\nwidth=\"1\"/>",
            "<!DOCTYPE svg [ <!ENTITY a \"b\"> ]><svg/>",
        ] {
            assert_eq!(image_mime(svg.as_bytes()), Some("image/svg+xml"), "{svg}");
        }
        for other in [
            "<!DOCTYPE html><html><body><svg/></body></html>",
            "<svgfoo/>",
            "<!-- never closed",
        ] {
            assert_eq!(image_mime(other.as_bytes()), None, "{other}");
        }
    }

    #[tokio::test]
    async fn private_and_insecure_addresses_are_refused() {
        for url in [
            "http://example.com/a.png",
            "https://user:secret@example.com/a.png",
            "https://127.0.0.1/a.png",
            "https://localhost/a.png",
            "file:///etc/passwd",
        ] {
            let refused = fetch_icon(Url::parse(url).unwrap()).await;
            assert!(matches!(refused, Err(AppError::BadRequest(_))), "{url}");
        }
    }

    const SVG: &[u8] = b"<svg xmlns='http://www.w3.org/2000/svg'/>";

    async fn offline() -> Result<Vec<u8>, AppError> {
        Err(AppError::NotFound("offline".into()))
    }

    #[tokio::test]
    async fn an_icon_is_downloaded_once_and_outlives_its_publisher() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("images").join("icon");
        let icon = || (SVG.to_vec(), "image/svg+xml");
        assert!(cached_icon(file.clone(), offline).await.is_err());
        let fetched = cached_icon(file.clone(), || async { Ok(SVG.to_vec()) }).await;
        assert_eq!(fetched.unwrap(), icon());
        assert_eq!(cached_icon(file.clone(), offline).await.unwrap(), icon());

        let aged = std::time::SystemTime::now() - 2 * REFRESH_AFTER;
        let age = |file: &Path| {
            let file = std::fs::File::options().write(true).open(file).unwrap();
            file.set_modified(aged).unwrap();
        };
        age(&file);
        assert_eq!(cached_icon(file.clone(), offline).await.unwrap(), icon());
        let newer = cached_icon(file.clone(), || async { Ok(b"GIF89a".to_vec()) }).await;
        assert_eq!(newer.unwrap(), icon(), "an old copy answers at once");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::fs::read(&file).unwrap() != b"GIF89a" {
            assert!(std::time::Instant::now() < deadline, "never refreshed");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn what_is_not_an_image_is_never_kept() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("icon");
        let page = || async { Ok(b"<html></html>".to_vec()) };
        assert!(cached_icon(file.clone(), page).await.is_err());
        assert!(!file.exists());
        std::fs::write(&file, b"torn").unwrap();
        assert!(cached_icon(file, offline).await.is_err());
    }
}
