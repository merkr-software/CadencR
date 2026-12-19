//! Text revisions cover the exact bytes returned by read, before
//! CodeMirror normalizes line endings. Even an explicit overwrite is conditional
//! on the revision observed when the user chose it.
use std::io::Write;
use std::path::Path;

use crate::error::AppError;
use crate::shared::file_digest::sha256_hex;

#[cfg(any(target_os = "linux", target_os = "macos"))]
mod permissions;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod unix;

pub(super) const MAX_BYTES: u64 = 100 * 1024 * 1024;
pub(super) const MISSING: &str = "missing";

// Serialize final validation and publication with editor rename, move and
// trash operations. Staging, hashing and syncing stay outside this lock.
pub(super) static MUTATIONS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A link can change targets without changing the file bytes. Keep direct
/// paths and plugin reads compatible with their existing content digests.
#[derive(Clone, Copy)]
pub(super) enum RevisionScope<'a> {
    Content,
    Target(&'a Path),
}

impl RevisionScope<'_> {
    pub(super) fn revision(self, digest: String) -> String {
        match self {
            Self::Content => digest,
            Self::Target(path) => {
                let target = sha256_hex(path.as_os_str().as_encoded_bytes());
                format!("{target}:{digest}")
            }
        }
    }
}

#[derive(Clone, Copy)]
pub(super) enum WriteMode<'a> {
    CreateNew,
    Save(&'a str, RevisionScope<'a>),
}

impl<'a> WriteMode<'a> {
    fn scope(self) -> RevisionScope<'a> {
        match self {
            Self::CreateNew => RevisionScope::Content,
            Self::Save(_, scope) => scope,
        }
    }
}

fn invalid(message: impl Into<String>) -> AppError {
    AppError::BadRequest(message.into())
}

fn conflict(revision: &str) -> AppError {
    AppError::coded(
        axum::http::StatusCode::CONFLICT,
        "EDITOR_FILE_CONFLICT",
        if revision == MISSING {
            "File was deleted on disk. Overwrite to recreate it."
        } else {
            "File changed on disk. Reload or explicitly overwrite the disk version."
        },
    )
    .with_public_details(serde_json::json!({ "revision": revision }))
}

/// Whether `meta` satisfies this platform's in-place save guards (regular file,
/// non-readonly, and on Unix: single hard link, writable mode bit, no suid/sgid/sticky).
pub(super) fn is_writable_in_place_metadata(meta: &std::fs::Metadata) -> bool {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        !meta.permissions().readonly() && unix::is_writable_metadata(meta)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        meta.is_file() && !meta.permissions().readonly()
    }
}

pub(super) fn write_file_no_follow(
    path: &Path,
    contents: &[u8],
    mode: WriteMode<'_>,
) -> Result<String, AppError> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    unix::publish(path, mode, |file| file.write_all(contents))?;
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    publish_portable(path, contents, mode)?;
    Ok(mode.scope().revision(sha256_hex(contents)))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn publish_portable(path: &Path, contents: &[u8], mode: WriteMode<'_>) -> Result<(), AppError> {
    use std::io;
    let failure = |error: io::Error| invalid(format!("Cannot save file: {error}"));
    let dir = path.parent().ok_or_else(|| invalid("Missing parent"))?;
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(failure)?;
    temp.write_all(contents).map_err(failure)?;
    temp.as_file().sync_all().map_err(failure)?;
    let _guard = MUTATIONS.blocking_lock();
    if let WriteMode::Save(expected, scope) = mode {
        match std::fs::symlink_metadata(path) {
            Ok(metadata) if !metadata.is_file() || metadata.permissions().readonly() => {
                return Err(invalid("Cannot replace a protected or non-regular file"));
            }
            Ok(_) => {
                let (actual, _) = crate::shared::file_digest::sha256_regular_file(path, MAX_BYTES)
                    .map_err(failure)?;
                let actual = scope.revision(actual);
                if actual != expected {
                    return Err(conflict(&actual));
                }
                temp.persist(path).map_err(|error| failure(error.error))?;
                return Ok(());
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                if expected != MISSING {
                    return Err(conflict(MISSING));
                }
            }
            Err(error) => return Err(failure(error)),
        }
    }
    temp.persist_noclobber(path)
        .map_err(|error| failure(error.error))?;
    Ok(())
}

#[cfg(test)]
fn canonical_tempdir() -> tempfile::TempDir {
    tempfile::tempdir_in(std::env::temp_dir().canonicalize().unwrap()).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_one_concurrent_save_from_a_shared_revision_can_succeed() {
        let dir = canonical_tempdir();
        let file = dir.path().join("text");
        let initial = write_file_no_follow(
            &file,
            b"start",
            WriteMode::Save(MISSING, RevisionScope::Content),
        )
        .unwrap();
        let gate = std::sync::Barrier::new(2);
        let mode = WriteMode::Save(&initial, RevisionScope::Content);
        let results = std::thread::scope(|scope| {
            let jobs = [b"first".as_slice(), b"second"].map(|contents| {
                scope.spawn(|| {
                    gate.wait();
                    write_file_no_follow(&file, contents, mode)
                })
            });
            jobs.map(|job| job.join().unwrap())
        });
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        let published = sha256_hex(&fs::read(&file).unwrap());
        for result in results {
            match result {
                Ok(revision) => assert_eq!(revision, published),
                Err(error) => assert_eq!(error.coded_error_or(""), "EDITOR_FILE_CONFLICT"),
            }
        }
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[tokio::test]
    async fn stale_overwrite_cannot_replace_a_newer_edit_or_recreate_a_deleted_file() {
        use axum::response::IntoResponse;
        let dir = canonical_tempdir();
        let path = dir.path().join("file");
        let errors = tokio::task::spawn_blocking(move || {
            let save = |rev: &str| {
                write_file_no_follow(&path, b"mine", WriteMode::Save(rev, RevisionScope::Content))
            };
            fs::write(&path, b"outside").unwrap();
            let changed = save(&sha256_hex(b"before!")).unwrap_err();
            assert_eq!(fs::read(&path).unwrap(), b"outside");
            fs::remove_file(&path).unwrap();
            let deleted = save(&sha256_hex(b"outside")).unwrap_err();
            assert!(!path.exists());
            let revision = save(MISSING).unwrap();
            assert_eq!(revision, sha256_hex(b"mine"));
            let recreated = save(MISSING).unwrap_err();
            [changed, deleted, recreated]
        })
        .await
        .unwrap();
        for (error, revision) in
            errors
                .into_iter()
                .zip([sha256_hex(b"outside"), MISSING.into(), sha256_hex(b"mine")])
        {
            let response = error.into_response();
            assert_eq!(response.status(), 409);
            let bytes = axum::body::to_bytes(response.into_body(), 2048)
                .await
                .unwrap();
            let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["code"], "EDITOR_FILE_CONFLICT");
            assert_eq!(body["details"]["revision"], revision);
        }
    }
}
