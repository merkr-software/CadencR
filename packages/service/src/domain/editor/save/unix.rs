//! All operations on a save use the same directory descriptor. Neither a
//! parent swap nor a final symlink can redirect the staged bytes.
use std::ffi::OsStr;
use std::fs::{File, Metadata};
use std::io::{self, Read, Write};
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use rustix::fs::{
    openat, renameat, renameat_with, statat, unlinkat, AtFlags, Mode, OFlags, RenameFlags, CWD,
};
use sha2::{Digest, Sha256};

use super::{conflict, invalid, RevisionScope, WriteMode, MISSING, MUTATIONS};
use crate::error::AppError;
use crate::shared::discard::cleanup;

fn directory(path: &Path) -> io::Result<File> {
    let flags = OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let mut dir = openat(CWD, "/", flags, Mode::empty())?;
    for component in path
        .strip_prefix("/")
        .map_err(|_| io::ErrorKind::InvalidInput)?
        .iter()
    {
        dir = openat(&dir, component, flags, Mode::empty())?;
    }
    Ok(dir.into())
}

fn io_error(error: impl Into<io::Error>) -> AppError {
    let error = error.into();
    match error.kind() {
        io::ErrorKind::AlreadyExists => invalid("File already exists"),
        io::ErrorKind::PermissionDenied => invalid("Permission denied while saving file"),
        io::ErrorKind::NotFound => AppError::NotFound("Save directory not found".into()),
        _ => invalid(format!("Cannot save file: {error}")),
    }
}

/// Shared Unix metadata predicate matching `current_file`'s in-place save guards.
pub(super) fn is_writable_metadata(meta: &Metadata) -> bool {
    meta.is_file() && meta.nlink() == 1 && meta.mode() & 0o222 != 0 && meta.mode() & 0o7000 == 0
}

fn current_file(dir: &File, name: &OsStr) -> Result<Option<File>, AppError> {
    let info = match statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(info) => info,
        Err(rustix::io::Errno::NOENT) => return Ok(None),
        Err(error) => return Err(io_error(error)),
    };
    if !rustix::fs::FileType::from_raw_mode(info.st_mode).is_file() {
        return Err(invalid(
            "Cannot replace symbolic links, directories or special files",
        ));
    }
    // Opening for writing (without truncation) also enforces ACLs and flags
    // that a directory-level rename alone would bypass.
    let flags = OFlags::RDWR | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = File::from(openat(dir, name, flags, Mode::empty()).map_err(io_error)?);
    let meta = file.metadata().map_err(io_error)?;
    if !is_writable_metadata(&meta) {
        if !meta.is_file() || meta.nlink() != 1 {
            return Err(invalid("Cannot replace special files or hard links"));
        }
        return Err(invalid("Cannot replace a read-only or privileged file"));
    }
    Ok(Some(file))
}

fn revision(file: &File) -> Result<String, AppError> {
    let mut digest = Sha256::new();
    let mut buffer = vec![0; 65536];
    let mut reader = file.take(super::MAX_BYTES + 1);
    loop {
        let n = reader.read(&mut buffer).map_err(io_error)?;
        if n == 0 {
            break;
        }
        if reader.limit() == 0 {
            return Err(invalid("File exceeds 100MB size limit"));
        }
        digest.update(&buffer[..n]);
    }
    Ok(digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

fn prepare(
    dir: &File,
    name: &OsStr,
    expected: &str,
    scope: RevisionScope<'_>,
    temp: &File,
) -> Result<Option<Metadata>, AppError> {
    let source = {
        let _guard = MUTATIONS.blocking_lock();
        current_file(dir, name)?
    };
    let Some(file) = source else {
        return if expected == MISSING {
            Ok(None)
        } else {
            Err(conflict(MISSING))
        };
    };
    let original = file.metadata().map_err(io_error)?;
    let actual = scope.revision(revision(&file)?);
    if actual != expected {
        return Err(conflict(&actual));
    }
    super::permissions::preserve(&file, temp, &original).map_err(io_error)?;
    Ok(Some(original))
}

fn recheck(
    dir: &File,
    name: &OsStr,
    original: &Metadata,
    scope: RevisionScope<'_>,
) -> Result<(), AppError> {
    let Some(latest) = current_file(dir, name)? else {
        return Err(conflict(MISSING));
    };
    let now = latest.metadata().map_err(io_error)?;
    if original.dev() != now.dev()
        || original.ino() != now.ino()
        || original.ctime() != now.ctime()
        || original.ctime_nsec() != now.ctime_nsec()
        || original.len() != now.len()
    {
        return Err(conflict(&scope.revision(revision(&latest)?)));
    }
    Ok(())
}

fn verify_sibling(dir: &File, sibling: &str, temp: &File) -> io::Result<()> {
    let named = statat(dir, sibling, AtFlags::SYMLINK_NOFOLLOW)?;
    let opened = rustix::fs::fstat(temp)?;
    if named.st_ino != opened.st_ino || named.st_dev != opened.st_dev || named.st_nlink != 1 {
        return Err(io::Error::other("Staged file changed"));
    }
    Ok(())
}

pub(super) fn publish(
    path: &Path,
    mode: WriteMode<'_>,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> Result<(), AppError> {
    let name = path
        .file_name()
        .ok_or_else(|| invalid("Missing file name"))?;
    let parent = path.parent().ok_or_else(|| invalid("Missing parent"))?;
    let dir = directory(parent).map_err(io_error)?;
    let sibling = format!(".cadencr-{}.tmp", uuid::Uuid::new_v4());
    let flags = OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    let permissions = match mode {
        WriteMode::CreateNew => 0o666, // empty file from the explorer, subject to umask
        WriteMode::Save(..) => 0o600,
    };
    let mut temp = File::from(
        openat(&dir, &sibling, flags, Mode::from_raw_mode(permissions)).map_err(io_error)?,
    );
    let result = (|| {
        write(&mut temp)
            .and_then(|()| temp.flush())
            .map_err(io_error)?;
        let original = match mode {
            WriteMode::CreateNew => None,
            WriteMode::Save(expected, scope) => prepare(&dir, name, expected, scope, &temp)?,
        };
        temp.sync_all().map_err(io_error)?;
        let _guard = MUTATIONS.blocking_lock();
        let current = directory(parent)
            .map_err(io_error)?
            .metadata()
            .map_err(io_error)?;
        let opened = dir.metadata().map_err(io_error)?;
        if current.dev() != opened.dev() || current.ino() != opened.ino() {
            return Err(invalid("Save directory changed"));
        }
        verify_sibling(&dir, &sibling, &temp).map_err(io_error)?;
        // Commit point. No fallible work after publication. An unrelated
        // process can still race the last inspection and the rename syscall.
        if let Some(original) = original {
            recheck(&dir, name, &original, mode.scope())?;
            renameat(&dir, &sibling, &dir, name).map_err(io_error)
        } else {
            renameat_with(&dir, &sibling, &dir, name, RenameFlags::NOREPLACE).map_err(io_error)
        }
    })();
    if result.is_err() {
        cleanup(
            verify_sibling(&dir, &sibling, &temp)
                .and_then(|()| Ok(unlinkat(&dir, &sibling, AtFlags::empty())?)),
            "remove staged editor file",
        );
    }
    result
}

#[cfg(test)]
mod tests {
    use super::super::canonical_tempdir;
    use super::*;
    use crate::shared::file_digest::sha256_hex;
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn short_write_and_failure_do_not_publish_or_leave_staging_files() {
        let root = canonical_tempdir();
        let target = root.path().join("target");
        fs::write(&target, b"old").unwrap();
        let before = target.metadata().unwrap();
        for (path, mode) in [
            (
                target.clone(),
                WriteMode::Save(&sha256_hex(b"old"), RevisionScope::Content),
            ),
            (root.path().join("new"), WriteMode::CreateNew),
        ] {
            let error = publish(&path, mode, |temp| {
                temp.write_all(b"partial")?;
                Err(io::Error::from_raw_os_error(libc::ENOSPC))
            })
            .unwrap_err();
            assert!(error.to_string().contains("No space"));
            assert_eq!(fs::read(&target).unwrap(), b"old");
            assert_eq!(target.metadata().unwrap().ino(), before.ino());
            assert_eq!(root.path().read_dir().unwrap().count(), 1);
        }
    }

    #[test]
    fn external_edit_delete_or_link_during_staging_wins() {
        let dir = canonical_tempdir();
        let path = dir.path().join("file");
        let victim = dir.path().join("victim");
        fs::write(&victim, b"untouched").unwrap();
        for change in ["edit", "delete", "link"] {
            fs::write(&path, b"original").unwrap();
            let error = publish(
                &path,
                WriteMode::Save(&sha256_hex(b"original"), RevisionScope::Content),
                |temp| {
                    temp.write_all(b"mine")?;
                    match change {
                        "edit" => fs::write(&path, b"external"),
                        "delete" => fs::remove_file(&path),
                        _ => {
                            fs::remove_file(&path)?;
                            symlink(&victim, &path)
                        }
                    }
                },
            )
            .unwrap_err();
            if change != "link" {
                assert_eq!(error.coded_error_or(""), "EDITOR_FILE_CONFLICT");
            }
            match change {
                "edit" => assert_eq!(fs::read(&path).unwrap(), b"external"),
                "delete" => assert!(!path.exists()),
                _ => assert!(path.is_symlink()),
            }
        }
        assert_eq!(fs::read(victim).unwrap(), b"untouched");
        assert_eq!(dir.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn atomic_publish_keeps_private_executable_permissions_and_open_reader() {
        use rustix::fs::{fgetxattr, fsetxattr, XattrFlags};
        let dir = canonical_tempdir();
        let path = dir.path().join("script");
        fs::write(&path, b"before").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o710)).unwrap();
        let mut reader = File::open(&path).unwrap();
        fsetxattr(&reader, "user.editor", b"test", XattrFlags::empty()).unwrap();
        publish(
            &path,
            WriteMode::Save(&sha256_hex(b"before"), RevisionScope::Content),
            |file| file.write_all(b"after"),
        )
        .unwrap();
        let mut previous = String::new();
        reader.read_to_string(&mut previous).unwrap();
        assert_eq!(previous, "before");
        assert_eq!(fs::read(&path).unwrap(), b"after");
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o710);
        let mut attr = [0; 4];
        fgetxattr(File::open(&path).unwrap(), "user.editor", &mut attr[..]).unwrap();
        assert_eq!(&attr, b"test");
    }

    #[test]
    fn refuses_read_only_hard_links_directories_and_dangling_links() {
        let dir = canonical_tempdir();
        let target = dir.path().join("target");
        fs::write(&target, "old").unwrap();
        let attempt = |path: &Path| {
            publish(
                path,
                WriteMode::Save(&sha256_hex(b"old"), RevisionScope::Content),
                |file| file.write_all(b"new"),
            )
        };
        assert!(attempt(dir.path()).is_err());
        let link = dir.path().join("link");
        symlink("missing", &link).unwrap();
        assert!(attempt(&link).is_err());
        assert!(link.is_symlink());
        fs::set_permissions(&target, fs::Permissions::from_mode(0o400)).unwrap();
        assert!(attempt(&target).is_err());
        fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
        fs::hard_link(&target, dir.path().join("alias")).unwrap();
        assert!(attempt(&target).is_err());
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert_eq!(dir.path().read_dir().unwrap().count(), 3);
    }

    #[test]
    fn a_substituted_staging_name_is_never_published_or_removed() {
        let dir = canonical_tempdir();
        let path = dir.path().join("new");
        publish(&path, WriteMode::CreateNew, |temp| {
            temp.write_all(b"mine")?;
            let sibling = dir.path().read_dir()?.next().unwrap()?.path();
            fs::remove_file(&sibling)?;
            symlink("untouched", sibling)
        })
        .unwrap_err();
        assert!(!path.is_symlink() && !path.exists());
        assert!(dir
            .path()
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path()
            .is_symlink());
    }

    #[test]
    fn swapped_parent_cannot_redirect_publish_or_cleanup() {
        let dir = canonical_tempdir();
        let parent = dir.path().join("parent");
        let moved = dir.path().join("moved");
        let outside = canonical_tempdir();
        fs::create_dir(&parent).unwrap();
        publish(&parent.join("new"), WriteMode::CreateNew, |temp| {
            fs::rename(&parent, &moved)?;
            symlink(outside.path(), &parent)?;
            temp.write_all(b"staged")
        })
        .unwrap_err();
        assert_eq!(moved.read_dir().unwrap().count(), 0);
        assert_eq!(outside.path().read_dir().unwrap().count(), 0);
    }
}
