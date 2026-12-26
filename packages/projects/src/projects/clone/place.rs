//! Where a clone lands, every step anchored to the clones root.
//!
//! Each folder between the root and the destination is opened relative to its
//! parent without following links (`openat` + `O_NOFOLLOW`): a symbolic link,
//! or a folder that belongs to another repository's working tree (a nested
//! identity such as `host/a/b/c` inside the clone of `host/a/b`), stops the
//! walk with [`PlaceError::Unsafe`]. Git clones into a staging folder the job
//! creates exclusively under `<root>/.staging/` — the root's own volume, so the
//! final move is one `renameat` that never replaces anything — and only that
//! folder is ever removed. Calls block: run them off the async runtime.

use std::ffi::{CStr, CString, OsStr};
use std::io;
use std::os::fd::OwnedFd;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use rustix::fs::{self as rfs, AtFlags, FileType, Mode, OFlags, RenameFlags};
use rustix::io::Errno;

/// The service-owned folder of the clones root holding staging folders. No
/// identity can name it: hosts never start with `.`.
pub(super) const STAGING_AREA: &str = ".staging";

#[derive(Debug)]
pub enum PlaceError {
    /// A symbolic link, a file, or another repository's folder on the way.
    Unsafe(String),
    Io(io::Error),
}

impl From<Errno> for PlaceError {
    fn from(errno: Errno) -> Self {
        Self::Io(errno.into())
    }
}

impl From<io::Error> for PlaceError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// What the destination holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Occupant {
    Nothing,
    EmptyFolder,
    /// A folder with a `.git`: maybe this repository.
    Repository,
    /// A folder with other files, or a file.
    Other,
}

/// An open folder of the clones tree, and its path for git and messages.
pub struct Folder {
    fd: OwnedFd,
    path: PathBuf,
}

impl Folder {
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The clones root, created if missing. Its own path is the service's
    /// (`app_paths`) and is trusted as is.
    pub fn open_root(root: &Path) -> io::Result<Self> {
        std::fs::create_dir_all(root)?;
        let fd = rfs::open(
            root,
            OFlags::DIRECTORY | OFlags::RDONLY | OFlags::CLOEXEC,
            Mode::empty(),
        )?;
        Ok(Self {
            fd,
            path: root.to_path_buf(),
        })
    }

    /// The folder named `name` here, never through a link; created (0755)
    /// when missing and `create`, else `None`.
    fn child(&self, name: &str, create: bool) -> Result<Option<Folder>, PlaceError> {
        if create {
            match rfs::mkdirat(&self.fd, name, Mode::from_raw_mode(0o755)) {
                Ok(()) | Err(Errno::EXIST) => {}
                Err(errno) => return Err(errno.into()),
            }
        }
        let flags = OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::RDONLY | OFlags::CLOEXEC;
        match rfs::openat(&self.fd, name, flags, Mode::empty()) {
            Ok(fd) => Ok(Some(Folder {
                fd,
                path: self.path.join(name),
            })),
            Err(Errno::NOENT) if !create => Ok(None),
            Err(Errno::LOOP | Errno::NOTDIR) => Err(PlaceError::Unsafe(format!(
                "{} is a symbolic link or a file",
                self.path.join(name).display()
            ))),
            Err(errno) => Err(errno.into()),
        }
    }

    fn has(&self, name: &str) -> Result<bool, PlaceError> {
        match rfs::statat(&self.fd, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(_) => Ok(true),
            Err(Errno::NOENT) => Ok(false),
            Err(errno) => Err(errno.into()),
        }
    }
}

/// The folder that holds the destination `key` (`host/owner/repo`, from
/// `RemoteIdentity::destination_key`) and the destination's own name. Missing
/// folders are created when `create`; otherwise a missing one is `None`.
pub fn parent_of(
    root: &Folder,
    key: &str,
    create: bool,
) -> Result<Option<(Folder, String)>, PlaceError> {
    let segments: Vec<&str> = key.split('/').collect();
    let Some((name, parents)) = segments.split_last() else {
        return Err(PlaceError::Unsafe("empty clone folder name".into()));
    };
    let Some((host, parents)) = parents.split_first() else {
        return Err(PlaceError::Unsafe(
            "a clone folder needs a host folder".into(),
        ));
    };
    let mut folder = match root.child(host, create)? {
        Some(folder) => folder,
        None => return Ok(None),
    };
    for segment in parents {
        if folder.has(".git")? {
            return Err(PlaceError::Unsafe(format!(
                "{} belongs to another repository",
                folder.path.display()
            )));
        }
        folder = match folder.child(segment, create)? {
            Some(folder) => folder,
            None => return Ok(None),
        };
    }
    if folder.has(".git")? {
        return Err(PlaceError::Unsafe(format!(
            "{} belongs to another repository",
            folder.path.display()
        )));
    }
    Ok(Some((folder, (*name).to_string())))
}

/// What `name` in `parent` holds, never through a link.
pub fn occupant(parent: &Folder, name: &str) -> Result<Occupant, PlaceError> {
    let stat = match rfs::statat(&parent.fd, name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(Errno::NOENT) => return Ok(Occupant::Nothing),
        Err(errno) => return Err(errno.into()),
    };
    match FileType::from_raw_mode(stat.st_mode) {
        FileType::Directory => {}
        FileType::Symlink => {
            return Err(PlaceError::Unsafe(format!(
                "{} is a symbolic link",
                parent.path.join(name).display()
            )))
        }
        _ => return Ok(Occupant::Other),
    }
    let Some(folder) = parent.child(name, false)? else {
        return Ok(Occupant::Nothing);
    };
    let mut entries = rfs::Dir::read_from(&folder.fd)?;
    let mut any = false;
    for entry in &mut entries {
        let entry = entry?;
        let entry_name = entry.file_name().to_bytes();
        if entry_name == b"." || entry_name == b".." {
            continue;
        }
        if entry_name == b".git" {
            return Ok(Occupant::Repository);
        }
        any = true;
    }
    Ok(if any {
        Occupant::Other
    } else {
        Occupant::EmptyFolder
    })
}

/// A staging folder this job created, so the only one it may remove.
pub struct Staging {
    area: Folder,
    name: String,
}

impl Staging {
    /// A new, empty, private folder under `<root>/.staging/`.
    pub fn create(root: &Folder) -> Result<Self, PlaceError> {
        let area = root
            .child(STAGING_AREA, true)?
            .ok_or_else(|| PlaceError::Io(io::Error::other("the staging area vanished")))?;
        let name = uuid::Uuid::new_v4().simple().to_string();
        // Exclusive: an existing entry of that name is an error, never reused.
        rfs::mkdirat(&area.fd, name.as_str(), Mode::from_raw_mode(0o700))?;
        Ok(Self { area, name })
    }

    pub fn path(&self) -> PathBuf {
        self.area.path.join(&self.name)
    }

    /// Move the clone to `name` in `parent`, which must hold nothing or an
    /// empty folder; never replaces anything. `Err` leaves the staging
    /// folder for [`Staging::remove`].
    pub fn publish(&self, parent: &Folder, name: &str) -> Result<(), PlaceError> {
        match rfs::unlinkat(&parent.fd, name, AtFlags::REMOVEDIR) {
            Ok(()) | Err(Errno::NOENT) => {}
            Err(Errno::NOTEMPTY | Errno::EXIST | Errno::NOTDIR) => {
                return Err(PlaceError::Io(io::ErrorKind::AlreadyExists.into()))
            }
            Err(errno) => return Err(errno.into()),
        }
        rfs::renameat_with(
            &self.area.fd,
            self.name.as_str(),
            &parent.fd,
            name,
            RenameFlags::NOREPLACE,
        )
        .map_err(|errno| match errno {
            Errno::EXIST | Errno::NOTEMPTY => PlaceError::Io(io::ErrorKind::AlreadyExists.into()),
            errno => errno.into(),
        })
    }

    /// Remove the staging folder and what git left in it, relative to the
    /// staging area's open folder: no path is resolved again on the way.
    pub fn remove(&self) -> io::Result<()> {
        match remove_tree(&self.area.fd, &CString::new(self.name.as_str())?) {
            Err(Errno::NOENT) => Ok(()),
            result => result.map_err(io::Error::from),
        }
    }
}

/// Folders deeper than this under a staging folder are not removed: each
/// level holds a file descriptor while its content goes.
const MAX_REMOVE_DEPTH: usize = 64;

/// Remove `name` in `parent` and, for a folder, everything under it, each
/// entry opened relative to its own folder and never through a link (a link
/// is removed, not followed).
fn remove_tree(parent: &OwnedFd, name: &CStr) -> Result<(), Errno> {
    remove_tree_at(parent, name, 0)
}

fn remove_tree_at(parent: &OwnedFd, name: &CStr, depth: usize) -> Result<(), Errno> {
    let stat = rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)?;
    if FileType::from_raw_mode(stat.st_mode) != FileType::Directory {
        return rfs::unlinkat(parent, name, AtFlags::empty());
    }
    let folder = rfs::openat(
        parent,
        name,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    if depth >= MAX_REMOVE_DEPTH {
        return Err(Errno::NAMETOOLONG);
    }
    let mut children = Vec::new();
    for entry in rfs::Dir::read_from(&folder)? {
        let entry = entry?;
        let child = entry.file_name();
        if child != c"." && child != c".." {
            children.push(child.to_owned());
        }
    }
    for child in children {
        match remove_tree_at(&folder, &child, depth + 1) {
            Ok(()) | Err(Errno::NOENT) => {}
            Err(errno) => return Err(errno),
        }
    }
    rfs::unlinkat(parent, name, AtFlags::REMOVEDIR)
}

/// Remove staging folders older than `age`: left by a service that stopped
/// mid-clone. A younger one may belong to a clone still running in another
/// service sharing this data folder. Returns how many were removed.
pub fn sweep_staging(root: &Folder, age: Duration) -> Result<usize, PlaceError> {
    let Some(area) = root.child(STAGING_AREA, false)? else {
        return Ok(0);
    };
    let now = SystemTime::now();
    let mut removed = 0;
    let mut failure = None;
    for entry in rfs::Dir::read_from(&area.fd)? {
        let entry = entry?;
        let name = OsStr::from_bytes(entry.file_name().to_bytes());
        let Some(name) = name.to_str().filter(|n| uuid::Uuid::try_parse(n).is_ok()) else {
            continue;
        };
        let stat = match rfs::statat(&area.fd, name, AtFlags::SYMLINK_NOFOLLOW) {
            // Removed meanwhile, by the job that owned it.
            Err(Errno::NOENT) => continue,
            stat => stat?,
        };
        let modified = SystemTime::UNIX_EPOCH + Duration::from_secs(stat.st_mtime.max(0) as u64);
        if now.duration_since(modified).unwrap_or_default() < age {
            continue;
        }
        let staging = Staging {
            area: Folder {
                fd: area.fd.try_clone()?,
                path: area.path.clone(),
            },
            name: name.to_string(),
        };
        // One that cannot go does not keep the others: try them all.
        match staging.remove() {
            Ok(()) => removed += 1,
            Err(error) => {
                failure.get_or_insert(error);
            }
        }
    }
    failure.map_or(Ok(removed), |error| Err(PlaceError::Io(error)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn root() -> (tempfile::TempDir, Folder) {
        let dir = tempfile::tempdir().unwrap();
        let root = Folder::open_root(&dir.path().join("projects")).unwrap();
        (dir, root)
    }

    #[test]
    fn a_clone_is_staged_privately_then_published_without_replacing() {
        let (_dir, root) = root();
        let staging = Staging::create(&root).unwrap();
        assert!(staging.path().starts_with(root.path().join(STAGING_AREA)));
        std::fs::write(staging.path().join("README.md"), "x").unwrap();
        let (parent, name) = parent_of(&root, "h/o/r", true).unwrap().unwrap();
        std::fs::create_dir(parent.path().join(&name)).unwrap();
        assert_eq!(occupant(&parent, &name).unwrap(), Occupant::EmptyFolder);
        staging.publish(&parent, &name).unwrap();
        assert_eq!(occupant(&parent, &name).unwrap(), Occupant::Other);
        assert!(root.path().join("h/o/r/README.md").is_file());

        let second = Staging::create(&root).unwrap();
        let refused = second.publish(&parent, &name).unwrap_err();
        assert!(matches!(refused, PlaceError::Io(e) if e.kind() == io::ErrorKind::AlreadyExists));
        assert!(
            root.path().join("h/o/r/README.md").is_file(),
            "never replaced"
        );
        second.remove().unwrap();
        assert!(!second.path().exists());
    }

    #[test]
    fn removing_a_staging_folder_removes_links_without_following_them() {
        let (dir, root) = root();
        let outside = dir.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("keep.txt"), "x").unwrap();
        let staging = Staging::create(&root).unwrap();
        std::fs::create_dir_all(staging.path().join("a/b/c")).unwrap();
        std::fs::write(staging.path().join("a/b/c/file"), "x").unwrap();
        symlink(&outside, staging.path().join("a/link")).unwrap();
        staging.remove().unwrap();
        assert!(!staging.path().exists());
        assert!(
            outside.join("keep.txt").is_file(),
            "the link's target stays"
        );
        staging.remove().unwrap();
    }

    #[test]
    fn a_link_on_the_way_is_refused_and_nothing_is_created_beyond_it() {
        let (dir, root) = root();
        let outside = dir.path().join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::create_dir_all(root.path().join("h")).unwrap();
        symlink(&outside, root.path().join("h/o")).unwrap();
        for create in [false, true] {
            assert!(matches!(
                parent_of(&root, "h/o/r", create),
                Err(PlaceError::Unsafe(_))
            ));
        }
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);

        let (parent, _) = parent_of(&root, "h/x", true).unwrap().unwrap();
        symlink(&outside, parent.path().join("x")).unwrap();
        assert!(matches!(occupant(&parent, "x"), Err(PlaceError::Unsafe(_))));
        let staging = Staging::create(&root).unwrap();
        assert!(staging.publish(&parent, "x").is_err());
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
    }

    #[test]
    fn a_folder_of_another_repository_is_not_a_parent() {
        let (_dir, root) = root();
        std::fs::create_dir_all(root.path().join("h/a/b/.git")).unwrap();
        assert!(matches!(
            parent_of(&root, "h/a/b/c", true),
            Err(PlaceError::Unsafe(_))
        ));
        assert!(!root.path().join("h/a/b/c").exists());
        let (parent, name) = parent_of(&root, "h/a/b", false).unwrap().unwrap();
        assert_eq!(occupant(&parent, &name).unwrap(), Occupant::Repository);
        assert!(parent_of(&root, "h/missing/r", false).unwrap().is_none());
    }

    #[test]
    fn only_old_staging_folders_are_swept() {
        let (_dir, root) = root();
        let fresh = Staging::create(&root).unwrap();
        let area = root.path().join(STAGING_AREA);
        std::fs::create_dir(area.join("not-a-job")).unwrap();
        assert_eq!(sweep_staging(&root, Duration::from_secs(3600)).unwrap(), 0);
        assert!(fresh.path().exists());
        assert_eq!(sweep_staging(&root, Duration::ZERO).unwrap(), 1);
        assert!(!fresh.path().exists());
        assert!(area.join("not-a-job").exists(), "not the service's");
    }
}
