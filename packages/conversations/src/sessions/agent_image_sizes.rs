//! The sizes of the images a page of messages shows, sent along with it.
//!
//! An image has no height until its bytes are there: on a phone opening a
//! conversation full of screenshots, each one pushes the text above it away as
//! it arrives. The files sit next to the service, which reads their first
//! bytes; the client then lays the images out right from its first frame.
//!
//! Best effort: an image that cannot be sized is left out, and the page never
//! waits long for them.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use percent_encoding::percent_decode_str;
use regex_lite::Regex;
use sqlx::SqlitePool;
use tokio::sync::mpsc;
use tokio::time::{timeout_at, Instant};

use super::agent_images::{image_path, ImagePath};
use super::models::{AgentBlock, AgentImageSize, SessionState};
use crate::shared::image_file::image_mime_for_path;
use cadencr_projects::features::service::get_feature_cwd;

/// The latest images of a page, which an opening conversation shows first.
const MAX_IMAGES: usize = 48;
/// Longest a page waits for them (a slow or sleeping disk): it leaves with those read by then.
const MAX_WAIT: Duration = Duration::from_millis(120);
/// Enough for the headers of every format, a JPEG's metadata included.
const HEADER_BYTES: u64 = 64 * 1024;

/// `![alt](src)`, `![alt](<src> "title")` and `<img src="src">`.
static IMAGE_SOURCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))|<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')"#,
    )
    .expect("the image source pattern is valid")
});

pub async fn shown_image_sizes(
    pool: &SqlitePool,
    feature_id: i64,
    sessions: &[SessionState],
) -> Vec<AgentImageSize> {
    // What is no local path (a web image) the client loads by itself.
    let sources: Vec<(String, ImagePath)> = image_sources(shown_replies(sessions))
        .into_iter()
        .filter_map(|src| local_path(&src).map(|path| (src, path)))
        .collect();
    if sources.is_empty() {
        return vec![];
    }
    let cwd = if sources
        .iter()
        .any(|(_, path)| matches!(path, ImagePath::Relative(_)))
    {
        working_dir(pool, feature_id).await
    } else {
        None
    };
    let files: Vec<(String, PathBuf)> = sources
        .into_iter()
        .filter_map(|(src, path)| match path {
            ImagePath::Absolute(path) => Some((src, path)),
            ImagePath::Relative(path) => Some((src, cwd.as_ref()?.join(path))),
        })
        .collect();
    sizes_within(MAX_WAIT, files, natural_size).await
}

/// The sizes `measure` finds in `files` before `wait` is over. The rest is not read.
async fn sizes_within(
    wait: Duration,
    files: Vec<(String, PathBuf)>,
    measure: impl Fn(&Path) -> Option<(u32, u32)> + Send + 'static,
) -> Vec<AgentImageSize> {
    let deadline = Instant::now() + wait;
    let (found, mut sizes) = mpsc::unbounded_channel();
    tokio::task::spawn_blocking(move || {
        for (src, file) in files {
            let size = measure(&file).map(|(width, height)| AgentImageSize { src, width, height });
            // Closed: the page has left without them.
            if found.is_closed() || size.is_some_and(|size| found.send(size).is_err()) {
                return;
            }
        }
    });
    let mut read = Vec::new();
    while let Ok(Some(size)) = timeout_at(deadline, sizes.recv()).await {
        read.push(size);
    }
    read
}

/// The folder relative sources start from. The history opens without it: its
/// images then get their size as they load.
async fn working_dir(pool: &SqlitePool, feature_id: i64) -> Option<PathBuf> {
    match get_feature_cwd(pool, feature_id).await {
        Ok(cwd) => Some(PathBuf::from(cwd)),
        Err(error) => {
            tracing::debug!(feature_id, %error, "no working directory to size images from");
            None
        }
    }
}

/// The messages the chat draws as markdown, latest first.
fn shown_replies(sessions: &[SessionState]) -> impl Iterator<Item = &str> {
    let blocks = sessions.iter().flat_map(|session| &session.blocks).rev();
    blocks.filter_map(|AgentBlock { type_, content, .. }| {
        (type_ == "text" && (content.contains("![") || content.contains("<img")))
            .then_some(content.as_str())
    })
}

/// The distinct images `replies` show, in the same order: the latest [`MAX_IMAGES`].
fn image_sources<'a>(replies: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut sources = Vec::new();
    for reply in replies {
        let shown: Vec<&str> = IMAGE_SOURCE
            .captures_iter(reply)
            .filter_map(|captures| Some(captures.iter().skip(1).flatten().next()?.as_str()))
            .collect();
        for src in shown.into_iter().rev() {
            if sources.len() == MAX_IMAGES {
                return sources;
            }
            if seen.insert(src) {
                sources.push(src.to_owned());
            }
        }
    }
    sources
}

fn local_path(src: &str) -> Option<ImagePath> {
    let decoded = percent_decode_str(src).decode_utf8().ok()?;
    image_path(src, &decoded).ok()
}

/// The size an `<img>` gives the file, or `None` when its header does not tell.
fn natural_size(file: &Path) -> Option<(u32, u32)> {
    // By what a link points at, like the image route.
    let file = std::fs::canonicalize(file).ok()?;
    let mime = image_mime_for_path(&file)?;
    if !file.is_file() {
        return None;
    }
    let mut header = Vec::new();
    std::fs::File::open(&file)
        .ok()?
        .take(HEADER_BYTES)
        .read_to_end(&mut header)
        .ok()?;
    // Its metadata can turn it on its side, which the browser applies.
    if mime == "image/jpeg" && header.windows(6).any(|bytes| bytes == b"Exif\0\0") {
        return None;
    }
    let size = imagesize::blob_size(&header).ok()?;
    let width = u32::try_from(size.width).ok()?;
    let height = u32::try_from(size.height).ok()?;
    (width > 0 && height > 0).then_some((width, height))
}

#[cfg(test)]
mod tests {
    use std::sync::{mpsc as sync_mpsc, Arc, Mutex};

    use cadencr_plugin_core::raster::test_support::png;

    use super::*;

    #[test]
    fn finds_every_way_a_message_shows_an_image() {
        let reply = "![before](/tmp/a.png) then ![after](/tmp/b.png \"After\")\n\
            ![spaced](</tmp/my shot.png>) <img width=\"320\" src=\"c.png\"> [link](/tmp/d.png)";
        assert_eq!(
            image_sources([reply].into_iter()),
            ["c.png", "/tmp/my shot.png", "/tmp/b.png", "/tmp/a.png"]
        );
    }

    #[test]
    fn a_page_full_of_images_keeps_the_latest() {
        let shots = |from: usize, to: usize| -> String {
            (from..to).map(|n| format!("![]({n}.png) ")).collect()
        };
        let (earlier, latest) = (shots(0, 40), shots(30, 60));
        let sources = image_sources([latest.as_str(), earlier.as_str()].into_iter());
        assert_eq!(sources.len(), MAX_IMAGES);
        assert_eq!(sources[0], "59.png");
        assert_eq!(sources[MAX_IMAGES - 1], "12.png");
    }

    #[tokio::test]
    async fn a_slow_disk_keeps_what_was_read_and_nothing_goes_on_reading() {
        let files = ["quick", "stuck", "never"].map(|name| (name.to_owned(), PathBuf::from(name)));
        let (unblock, blocked) = sync_mpsc::channel::<()>();
        let (alive, ended) = sync_mpsc::channel::<()>();
        let measured = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&measured);
        let measure = move |file: &Path| {
            let _held_until_the_reading_ends = &alive;
            log.lock().unwrap().push(file.display().to_string());
            if file == Path::new("stuck") {
                blocked.recv().unwrap();
            }
            Some((1200, 600))
        };

        let sizes = sizes_within(Duration::from_millis(250), files.to_vec(), measure).await;
        unblock.send(()).unwrap();
        ended.recv().unwrap_err();

        assert_eq!(sizes.len(), 1);
        assert_eq!(sizes[0].src, "quick");
        assert_eq!(*measured.lock().unwrap(), ["quick", "stuck"]);
    }

    #[test]
    fn only_local_files_are_looked_up() {
        assert_eq!(local_path("https://example.com/a.png"), None);
        assert_eq!(
            local_path("/tmp/my%20shot.png"),
            Some(ImagePath::Absolute("/tmp/my shot.png".into()))
        );
        assert_eq!(
            local_path("qa/a.png"),
            Some(ImagePath::Relative("qa/a.png".into()))
        );
    }

    #[test]
    fn reads_the_size_from_the_header_alone() {
        let dir = tempfile::tempdir().unwrap();
        let shot = dir.path().join("shot.png");
        std::fs::write(&shot, png(1206, 2622)).unwrap();
        assert_eq!(natural_size(&shot), Some((1206, 2622)));
    }

    #[test]
    fn leaves_out_what_the_browser_would_size_otherwise() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.png");
        let secret = dir.path().join("secret.txt");
        std::fs::write(&secret, png(10, 10)).unwrap();
        let turned = dir.path().join("turned.jpg");
        std::fs::write(&turned, b"\xff\xd8\xff\xe1\0\x10Exif\0\0rest").unwrap();
        for file in [missing, secret, turned] {
            assert_eq!(natural_size(&file), None, "{}", file.display());
        }
    }
}
