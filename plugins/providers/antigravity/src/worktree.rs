//! Resolve Git metadata directories that live outside a linked worktree (or
//! monorepo subdirectory) so `agy acp --add-dir` can allow `git` commands to
//! run inside Antigravity's terminal sandbox without triggering `BypassSandbox`.

use std::ffi::OsString;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

const MAX_GIT_POINTER_BYTES: u64 = 8 * 1024;

/// Additional `--add-dir <path>` arguments for `agy acp` when `cwd` is inside
/// a linked Git worktree or a subdirectory of a Git repository whose `.git`
/// directory sits outside `cwd`.
pub(crate) fn extra_add_dir_args(
    cwd: &Path,
    home: Option<&Path>,
    existing_args: &[OsString],
) -> Vec<OsString> {
    let dirs = git_dirs_outside_cwd(cwd, home);
    if dirs.is_empty() {
        return Vec::new();
    }
    let already_added = parsed_add_dirs(existing_args);
    let mut args = Vec::new();
    for dir in dirs {
        if already_added.iter().any(|existing| existing == &dir) {
            continue;
        }
        args.push(OsString::from("--add-dir"));
        args.push(dir.into_os_string());
    }
    args
}

fn parsed_add_dirs(existing_args: &[OsString]) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let mut iter = existing_args.iter();
    while let Some(arg) = iter.next() {
        if arg == "--add-dir" {
            if let Some(value) = iter.next() {
                dirs.push(canonical_or_raw(Path::new(value)));
            }
        } else if let Some(value) = arg.to_str().and_then(|s| s.strip_prefix("--add-dir=")) {
            dirs.push(canonical_or_raw(Path::new(value)));
        }
    }
    dirs
}

fn canonical_or_raw(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn git_dirs_outside_cwd(cwd: &Path, home: Option<&Path>) -> Vec<PathBuf> {
    let Ok(canonical_cwd) = fs::canonicalize(cwd) else {
        return Vec::new();
    };
    let canonical_home = home.and_then(|path| fs::canonicalize(path).ok());
    let Some((repo_root, dot_git)) = find_dot_git(&canonical_cwd, canonical_home.as_deref()) else {
        return Vec::new();
    };
    let candidates = resolve_git_metadata_dirs(&repo_root, &dot_git);
    let mut selected: Vec<PathBuf> = Vec::new();
    for candidate in candidates {
        if !is_safe_git_add_dir(&candidate, &canonical_cwd, canonical_home.as_deref()) {
            continue;
        }
        if selected.iter().any(|kept| candidate.starts_with(kept)) {
            continue;
        }
        selected.retain(|kept| !kept.starts_with(&candidate));
        selected.push(candidate);
    }
    selected
}

fn find_dot_git(cwd: &Path, home: Option<&Path>) -> Option<(PathBuf, PathBuf)> {
    for ancestor in cwd.ancestors() {
        // Never walk into or above the user's home directory when cwd is below it:
        // a dotfiles repo in `$HOME/.git` should not widen unrelated sessions.
        if let Some(home) = home {
            if ancestor == home && cwd != home {
                break;
            }
        }
        let dot_git = ancestor.join(".git");
        if fs::symlink_metadata(&dot_git).is_ok() {
            return Some((ancestor.to_path_buf(), dot_git));
        }
    }
    None
}

fn resolve_git_metadata_dirs(repo_root: &Path, dot_git: &Path) -> Vec<PathBuf> {
    let Ok(meta) = fs::metadata(dot_git) else {
        return Vec::new();
    };
    if meta.is_dir() {
        return fs::canonicalize(dot_git)
            .ok()
            .filter(|dir| looks_like_git_dir(dir))
            .into_iter()
            .collect();
    }
    if !meta.is_file() {
        return Vec::new();
    }
    let Some(raw_gitdir) = read_pointer_line(dot_git)
        .and_then(|line| {
            line.strip_prefix("gitdir:")
                .map(str::trim)
                .map(str::to_owned)
        })
        .filter(|target| !target.is_empty())
    else {
        return Vec::new();
    };
    let Ok(gitdir) = fs::canonicalize(repo_root.join(raw_gitdir)) else {
        return Vec::new();
    };
    if !looks_like_git_dir(&gitdir) {
        return Vec::new();
    }
    let mut dirs = Vec::new();
    let commondir_file = gitdir.join("commondir");
    if let Some(raw_common) = read_pointer_line(&commondir_file).filter(|line| !line.is_empty()) {
        if let Ok(commondir) = fs::canonicalize(gitdir.join(raw_common)) {
            if looks_like_git_dir(&commondir) {
                dirs.push(commondir);
            }
        }
    }
    dirs.push(gitdir);
    dirs
}

fn read_pointer_line(path: &Path) -> Option<String> {
    let file = fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut buf = String::new();
    file.take(MAX_GIT_POINTER_BYTES + 1)
        .read_to_string(&mut buf)
        .ok()?;
    if buf.len() as u64 > MAX_GIT_POINTER_BYTES {
        return None;
    }
    buf.lines().next().map(|line| line.trim().to_owned())
}

fn looks_like_git_dir(dir: &Path) -> bool {
    dir.is_dir()
        && (dir.join("HEAD").is_file()
            || dir.join("objects").is_dir()
            || dir.join("commondir").is_file())
}

fn is_safe_git_add_dir(candidate: &Path, cwd: &Path, home: Option<&Path>) -> bool {
    if candidate.starts_with(cwd) {
        return false;
    }
    // Never grant `/`, any direct child of `/` (`/Users`, `/home`, `/etc`,
    // `/var`, `/System`, ...), `/private/etc`, `/private/var`, `$HOME`, or
    // any ancestor of `$HOME`.
    let Some(parent) = candidate.parent() else {
        return false;
    };
    if parent == Path::new("/")
        || candidate == Path::new("/private/etc")
        || candidate == Path::new("/private/var")
    {
        return false;
    }
    if let Some(home) = home {
        if candidate == home || home.starts_with(candidate) {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::extra_add_dir_args;
    use std::ffi::OsString;
    use std::fs;

    #[test]
    fn linked_worktree_adds_its_git_common_dir_once() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let main_git = home.join("repo/.git");
        let wt_git = main_git.join("worktrees/feat-1");
        let worktree = home.join("worktrees/feat-1");
        fs::create_dir_all(main_git.join("objects")).unwrap();
        fs::write(main_git.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::create_dir_all(&wt_git).unwrap();
        fs::write(wt_git.join("HEAD"), "ref: refs/heads/feat-1\n").unwrap();
        fs::write(wt_git.join("commondir"), "../..\n").unwrap();
        fs::create_dir_all(&worktree).unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", wt_git.display()),
        )
        .unwrap();

        let expected = fs::canonicalize(&main_git).unwrap();
        assert_eq!(
            extra_add_dir_args(&worktree, Some(&home), &[]),
            vec![
                OsString::from("--add-dir"),
                expected.clone().into_os_string()
            ]
        );
        // Subdirectory inside the linked worktree resolves the same common dir.
        let nested = worktree.join("packages/desktop");
        fs::create_dir_all(&nested).unwrap();
        assert_eq!(
            extra_add_dir_args(&nested, Some(&home), &[]),
            vec![
                OsString::from("--add-dir"),
                expected.clone().into_os_string()
            ]
        );
        // Existing `--add-dir` and `--add-dir=` forms are not duplicated.
        assert!(extra_add_dir_args(
            &worktree,
            Some(&home),
            &[
                OsString::from("--add-dir"),
                expected.clone().into_os_string()
            ],
        )
        .is_empty());
        assert!(extra_add_dir_args(
            &worktree,
            Some(&home),
            &[OsString::from(format!("--add-dir={}", expected.display()))],
        )
        .is_empty());
    }

    #[test]
    fn regular_repo_root_dotfiles_isolation_and_named_bare_repos() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        fs::create_dir_all(home.join(".git/objects")).unwrap();
        fs::write(home.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();

        // Subdirectory below `$HOME` does not inherit `$HOME/.git`.
        let plain_sub = home.join("scratch");
        fs::create_dir_all(&plain_sub).unwrap();
        assert!(extra_add_dir_args(&plain_sub, Some(&home), &[]).is_empty());

        // Regular repo root adds nothing; subdirectory adds enclosing `.git`.
        let repo = home.join("repo");
        fs::create_dir_all(repo.join(".git/objects")).unwrap();
        fs::write(repo.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        assert!(extra_add_dir_args(&repo, Some(&home), &[]).is_empty());

        let sub = repo.join("packages/app");
        fs::create_dir_all(&sub).unwrap();
        let expected = fs::canonicalize(repo.join(".git")).unwrap();
        assert_eq!(
            extra_add_dir_args(&sub, Some(&home), &[]),
            vec![OsString::from("--add-dir"), expected.into_os_string()]
        );

        // Relative `gitdir:` pointing to a bare repo named `home` or `etc` still works.
        let bare_named_etc = home.join("repos/etc");
        let wt_git = bare_named_etc.join("worktrees/wt");
        let wt = home.join("wt-rel");
        fs::create_dir_all(bare_named_etc.join("objects")).unwrap();
        fs::write(bare_named_etc.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::create_dir_all(&wt_git).unwrap();
        fs::write(wt_git.join("HEAD"), "ref: refs/heads/wt\n").unwrap();
        fs::write(wt_git.join("commondir"), "../..\n").unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), "gitdir: ../repos/etc/worktrees/wt\n").unwrap();
        let expected_bare = fs::canonicalize(&bare_named_etc).unwrap();
        assert_eq!(
            extra_add_dir_args(&wt, Some(&home), &[]),
            vec![OsString::from("--add-dir"), expected_bare.into_os_string()]
        );
    }

    #[test]
    fn refuses_home_or_non_git_pointers() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let worktree = home.join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(home.join("HEAD"), "fake\n").unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", home.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());

        let not_git = root.path().join("random-dir");
        fs::create_dir_all(&not_git).unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", not_git.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());
    }
}
