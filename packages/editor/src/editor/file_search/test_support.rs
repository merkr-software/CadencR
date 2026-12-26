//! Project trees for the tests of the walk and of the searches over it.

use std::path::{Path, PathBuf};

/// An empty folder, and its canonical path.
pub fn canonical_tempdir() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    (tmp, root)
}

/// Creates the file `relative` under `root`, with its parent folders.
pub fn write(root: &Path, relative: &str, content: &str) {
    let path = root.join(relative);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// Sets a directory's or file's mode to `000` and back to `755` on drop, so the
/// tempdir can be removed even when an assertion fails first.
#[cfg(unix)]
pub struct Locked(PathBuf);

#[cfg(unix)]
impl Locked {
    /// `None` when this process reads a `000` directory or file anyway
    /// (root, `CAP_DAC_READ_SEARCH`): the failure under test cannot happen.
    pub fn new(path: &Path) -> Option<Self> {
        use std::os::unix::fs::PermissionsExt;

        let is_dir = path.is_dir();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
        let locked = Self(path.to_path_buf());
        let readable = if is_dir {
            std::fs::read_dir(path).is_ok()
        } else {
            std::fs::File::open(path).is_ok()
        };
        if readable {
            eprintln!("skipped: {} stays readable at mode 000", path.display());
            return None;
        }
        Some(locked)
    }
}

#[cfg(unix)]
impl Drop for Locked {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;

        // No panic here: a drop during unwinding would abort the run.
        if let Err(error) =
            std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755))
        {
            eprintln!("couldn't restore {}: {error}", self.0.display());
        }
    }
}
