//! Git fixtures shared by the project tests (origin, clone).

use std::path::{Path, PathBuf};

/// Run `git args` in `dir`; panics when it fails.
pub(crate) fn git(dir: &Path, args: &[&str]) {
    let status = crate::shared::git_cli::git_std_command()
        .args(args)
        .current_dir(dir)
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

/// A bare repository `<root>/<name>.git` whose one commit holds `README.md`;
/// returns its path.
pub(crate) fn bare_repository(root: &Path, name: &str) -> PathBuf {
    let work = root.join(format!("{name}-work"));
    std::fs::create_dir(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    std::fs::write(work.join("README.md"), "hi").unwrap();
    git(&work, &["add", "."]);
    git(
        &work,
        &[
            "-c",
            "user.name=T",
            "-c",
            "user.email=t@t",
            "commit",
            "-q",
            "-m",
            "init",
        ],
    );
    let bare = root.join(format!("{name}.git"));
    git(
        root,
        &[
            "clone",
            "-q",
            "--bare",
            work.to_str().unwrap(),
            bare.to_str().unwrap(),
        ],
    );
    bare
}
