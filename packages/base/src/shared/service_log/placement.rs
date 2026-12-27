//! Which directory a service's log goes to, from its database.
//!
//! - The installed app's database, and any `--data-dir` run (whose roots are
//!   already its own): the platform logs dir.
//! - Another database in the installed app's database folder, or in a folder
//!   under it: a folder of its own under the logs dir, at the same relative
//!   path. Nothing but databases belongs in that tree.
//! - Any other database (a worktree's dev database, an ad-hoc one): beside
//!   it, `<database>.logs/`, so it never writes into the installed app's log.

use std::path::{Path, PathBuf};

use anyhow::Context;

use crate::shared::app_paths;

/// The installed app's database and logs dir, from the pinned `app_paths`.
pub(super) struct AppLocations {
    database: PathBuf,
    logs: PathBuf,
}

impl AppLocations {
    pub(super) fn resolve() -> Result<Self, String> {
        Ok(Self {
            database: app_paths::database_path()?,
            logs: app_paths::logs_dir()?,
        })
    }

    /// `database` is resolved the way the startup lock resolved it.
    pub(super) fn log_dir_for(
        &self,
        database: &Path,
        isolated_roots: bool,
    ) -> anyhow::Result<PathBuf> {
        if isolated_roots {
            return Ok(self.logs.clone());
        }
        let default = self.resolved_default()?;
        if database == self.database || default.as_deref() == Some(database) {
            return Ok(self.logs.clone());
        }
        // Inside the installed app's database folder, at any depth: under the
        // logs dir instead, at the same relative path.
        let folders = [
            self.database.parent(),
            default.as_deref().and_then(Path::parent),
        ];
        let inside = folders
            .into_iter()
            .flatten()
            .find_map(|folder| database.strip_prefix(folder).ok());
        if let Some(relative) = inside.filter(|relative| relative.file_name().is_some()) {
            return Ok(self.logs.join("databases").join(relative));
        }
        let mut beside = database.as_os_str().to_owned();
        beside.push(".logs");
        Ok(PathBuf::from(beside))
    }

    /// The default database resolved like the startup lock resolves one, so
    /// a symlinked home still names the same file. `None` while its folder
    /// does not exist: no database is in it then.
    fn resolved_default(&self) -> anyhow::Result<Option<PathBuf>> {
        match crate::startup_lock::resolve_db_path(&self.database) {
            Ok(default) => Ok(Some(default)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => {
                Err(error).with_context(|| format!("could not resolve {}", self.database.display()))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(root: &Path) -> AppLocations {
        AppLocations {
            database: root.join("database").join("cadencr.db"),
            logs: root.join("cache").join("logs"),
        }
    }

    #[test]
    fn the_installed_database_and_a_data_dir_run_use_the_platform_logs_dir() {
        let macos = app(Path::new("/Users/u/.cadencr"));
        let installed = Path::new("/Users/u/.cadencr/database/cadencr.db");
        assert_eq!(
            macos.log_dir_for(installed, false).unwrap(),
            PathBuf::from("/Users/u/.cadencr/cache/logs")
        );

        let linux = AppLocations {
            database: PathBuf::from("/home/u/.local/share/cadencr/database/cadencr.db"),
            logs: PathBuf::from("/home/u/.cache/cadencr/logs"),
        };
        let installed = Path::new("/home/u/.local/share/cadencr/database/cadencr.db");
        assert_eq!(
            linux.log_dir_for(installed, false).unwrap(),
            PathBuf::from("/home/u/.cache/cadencr/logs")
        );

        // `--data-dir` pinned every root inside the run, logs included.
        let qa = app(Path::new("/qa/run/app/data"));
        assert_eq!(
            qa.log_dir_for(Path::new("/qa/run/app/db/qa.db"), true)
                .unwrap(),
            PathBuf::from("/qa/run/app/data/cache/logs")
        );
    }

    #[test]
    fn another_database_keeps_its_log_beside_itself() {
        let root = tempfile::tempdir().unwrap();
        let dev = root.path().join("service").join("cadencr.local.db");
        assert_eq!(
            app(&root.path().join("home"))
                .log_dir_for(&dev, false)
                .unwrap(),
            root.path().join("service").join("cadencr.local.db.logs")
        );
    }

    #[test]
    fn another_database_in_the_installed_folder_logs_under_the_logs_dir() {
        let root = tempfile::tempdir().unwrap();
        let home = std::fs::canonicalize(root.path()).unwrap();
        std::fs::create_dir_all(home.join("database")).unwrap();
        let other = home.join("database").join("other.db");
        assert_eq!(
            app(&home).log_dir_for(&other, false).unwrap(),
            home.join("cache")
                .join("logs")
                .join("databases")
                .join("other.db")
        );
    }

    #[test]
    fn a_database_deeper_in_the_installed_folder_logs_under_the_logs_dir() {
        let root = tempfile::tempdir().unwrap();
        let home = std::fs::canonicalize(root.path()).unwrap();
        std::fs::create_dir_all(home.join("database").join("sub")).unwrap();
        let nested = home.join("database").join("sub").join("x.db");
        assert_eq!(
            app(&home).log_dir_for(&nested, false).unwrap(),
            home.join("cache")
                .join("logs")
                .join("databases")
                .join("sub")
                .join("x.db")
        );
    }

    #[test]
    fn a_missing_installed_folder_still_protects_its_path() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        // Neither folder exists: nothing to resolve, the plain path decides.
        let inside = home.join("database").join("sub").join("x.db");
        assert_eq!(
            app(&home).log_dir_for(&inside, false).unwrap(),
            home.join("cache")
                .join("logs")
                .join("databases")
                .join("sub")
                .join("x.db")
        );
        let elsewhere = root.path().join("work").join("x.db");
        assert_eq!(
            app(&home).log_dir_for(&elsewhere, false).unwrap(),
            root.path().join("work").join("x.db.logs")
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_home_still_names_the_installed_folder() {
        let root = tempfile::tempdir().unwrap();
        let real = std::fs::canonicalize(root.path()).unwrap().join("real");
        std::fs::create_dir_all(real.join("database")).unwrap();
        let home = root.path().join("home");
        std::os::unix::fs::symlink(&real, &home).unwrap();

        let locations = app(&home);
        let logs = home.join("cache").join("logs");
        let installed = real.join("database").join("cadencr.db");
        assert_eq!(locations.log_dir_for(&installed, false).unwrap(), logs);
        let other = real.join("database").join("other.db");
        assert_eq!(
            locations.log_dir_for(&other, false).unwrap(),
            logs.join("databases").join("other.db")
        );
        let nested = real.join("database").join("sub").join("x.db");
        assert_eq!(
            locations.log_dir_for(&nested, false).unwrap(),
            logs.join("databases").join("sub").join("x.db")
        );
    }
}
