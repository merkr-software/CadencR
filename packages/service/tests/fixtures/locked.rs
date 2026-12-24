//! Included with `#[path]` by the host's walk tests
//! (`src/domain/editor/file_search/listing.rs`) and by
//! `tests/integration/editor_search.rs`.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

/// Sets a directory's or file's mode to `000` and back to `755` on drop, so the
/// tempdir can be removed even when an assertion fails first.
pub struct Locked(PathBuf);

impl Locked {
    /// `None` when this process reads a `000` directory or file anyway
    /// (root, `CAP_DAC_READ_SEARCH`): the failure under test cannot happen.
    pub fn new(path: &Path) -> Option<Self> {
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

impl Drop for Locked {
    fn drop(&mut self) {
        // No panic here: a drop during unwinding would abort the run.
        if let Err(error) =
            std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755))
        {
            eprintln!("couldn't restore {}: {error}", self.0.display());
        }
    }
}
