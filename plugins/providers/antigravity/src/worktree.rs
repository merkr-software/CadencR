//! Resolve Git metadata directories that live outside a linked worktree,
//! submodule/separated gitdir, or monorepo subdirectory so `agy acp --add-dir`
//! can allow `git` commands to run inside Antigravity's terminal sandbox
//! without triggering `BypassSandbox`.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

const MAX_GIT_POINTER_BYTES: u64 = 8 * 1024;
const MAX_GIT_CONFIG_BYTES: u64 = 64 * 1024;

/// Additional `--add-dir <path>` arguments for `agy acp` when `cwd` is inside
/// a linked Git worktree, a separated gitdir/submodule with a reciprocal
/// `core.worktree`, or a subdirectory of a Git repository whose `.git`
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
    resolve_git_metadata_dir(&repo_root, &dot_git)
        .filter(|dir| is_safe_git_add_dir(dir, &canonical_cwd, canonical_home.as_deref()))
        .into_iter()
        .collect()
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

fn resolve_git_metadata_dir(canonical_repo_root: &Path, dot_git: &Path) -> Option<PathBuf> {
    let meta = fs::metadata(dot_git).ok()?;
    if meta.is_dir() {
        return fs::canonicalize(dot_git)
            .ok()
            .filter(|dir| is_valid_common_git_dir(dir));
    }
    if !meta.is_file() {
        return None;
    }
    let raw_gitdir = read_pointer_line(dot_git)
        .and_then(|line| {
            line.strip_prefix("gitdir:")
                .map(str::trim)
                .map(str::to_owned)
        })
        .filter(|target| !target.is_empty())?;
    let gitdir = fs::canonicalize(canonical_repo_root.join(raw_gitdir)).ok()?;
    match read_bounded_text_opt(&gitdir.join("commondir"), MAX_GIT_POINTER_BYTES) {
        Ok(Some(commondir_text)) => {
            if !is_valid_head_file(&gitdir.join("HEAD")) {
                return None;
            }
            let canonical_dot_git = fs::canonicalize(dot_git).ok()?;
            validate_linked_worktree(&gitdir, &commondir_text, &canonical_dot_git)
        }
        Ok(None) => (is_valid_common_git_dir(&gitdir)
            && config_links_worktree(&gitdir, canonical_repo_root))
        .then_some(gitdir),
        Err(()) => None,
    }
}

/// Validate a Git linked-worktree admin directory (`<common>/worktrees/<name>`):
/// requires a coherent common Git directory, `gitdir` residing under
/// `<common>/worktrees`, and a reciprocal `<gitdir>/gitdir` back-pointer to
/// `<repo_root>/.git`.
fn validate_linked_worktree(
    gitdir: &Path,
    commondir_text: &str,
    canonical_dot_git: &Path,
) -> Option<PathBuf> {
    let raw_common = commondir_text
        .lines()
        .next()
        .map(str::trim)
        .filter(|line| !line.is_empty())?;
    let commondir = fs::canonicalize(gitdir.join(raw_common)).ok()?;
    if !is_valid_common_git_dir(&commondir) {
        return None;
    }
    let expected_worktrees_dir = fs::canonicalize(commondir.join("worktrees")).ok()?;
    if gitdir.parent() != Some(expected_worktrees_dir.as_path()) {
        return None;
    }
    let raw_back = read_pointer_line(&gitdir.join("gitdir")).filter(|line| !line.is_empty())?;
    let back_dot_git = fs::canonicalize(gitdir.join(raw_back)).ok()?;
    (back_dot_git == canonical_dot_git).then_some(commondir)
}

/// Validate that a standalone `.git` file (such as a submodule or separated
/// gitdir) has a reciprocal `worktree = ...` entry in `<gitdir>/config`.
fn config_links_worktree(gitdir: &Path, canonical_repo_root: &Path) -> bool {
    let Some(contents) = read_bounded_text(&gitdir.join("config"), MAX_GIT_CONFIG_BYTES) else {
        return false;
    };
    let mut in_core = false;
    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            in_core = line[1..line.len() - 1].trim().eq_ignore_ascii_case("core");
            continue;
        }
        if !in_core {
            continue;
        }
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        if !key.trim().eq_ignore_ascii_case("worktree") {
            continue;
        }
        let raw_wt = val.trim().trim_matches('"');
        if !raw_wt.is_empty()
            && fs::canonicalize(gitdir.join(raw_wt)).is_ok_and(|wt| wt == canonical_repo_root)
        {
            return true;
        }
    }
    false
}

fn is_valid_common_git_dir(dir: &Path) -> bool {
    dir.is_dir()
        && is_valid_head_file(&dir.join("HEAD"))
        && dir.join("objects").is_dir()
        && (dir.join("refs").is_dir()
            || dir.join("reftable").is_dir()
            || dir.join("packed-refs").is_file())
}

fn is_valid_head_file(path: &Path) -> bool {
    let Some(line) = read_pointer_line(path) else {
        return false;
    };
    if let Some(target) = line.strip_prefix("ref:") {
        let target = target.trim();
        return !target.is_empty()
            && !target.contains("..")
            && !target.chars().any(char::is_whitespace);
    }
    (line.len() == 40 || line.len() == 64) && line.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read_pointer_line(path: &Path) -> Option<String> {
    read_bounded_text(path, MAX_GIT_POINTER_BYTES)?
        .lines()
        .next()
        .map(|line| line.trim().to_owned())
}

fn read_bounded_text(path: &Path, limit: u64) -> Option<String> {
    read_bounded_text_opt(path, limit).ok().flatten()
}

/// Returns `Ok(None)` if `path` does not exist, `Ok(Some(text))` for a regular
/// file within `limit`, or `Err(())` for non-regular/unreadable/oversized paths.
fn read_bounded_text_opt(path: &Path, limit: u64) -> Result<Option<String>, ()> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
    };
    if !file.metadata().map_err(|_| ())?.is_file() {
        return Err(());
    }
    let mut buf = String::new();
    file.take(limit + 1)
        .read_to_string(&mut buf)
        .map_err(|_| ())?;
    if buf.len() as u64 > limit {
        return Err(());
    }
    Ok(Some(buf))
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
    use std::path::Path;

    fn init_git_dir(dir: &Path) {
        fs::create_dir_all(dir.join("objects")).unwrap();
        fs::create_dir_all(dir.join("refs/heads")).unwrap();
        fs::write(dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    }

    fn init_linked_worktree(main_git: &Path, name: &str, worktree: &Path) {
        init_git_dir(main_git);
        let wt_git = main_git.join("worktrees").join(name);
        fs::create_dir_all(&wt_git).unwrap();
        fs::create_dir_all(worktree).unwrap();
        let dot_git = worktree.join(".git");
        fs::write(&dot_git, format!("gitdir: {}\n", wt_git.display())).unwrap();
        fs::write(wt_git.join("HEAD"), format!("ref: refs/heads/{name}\n")).unwrap();
        fs::write(wt_git.join("commondir"), "../..\n").unwrap();
        fs::write(wt_git.join("gitdir"), format!("{}\n", dot_git.display())).unwrap();
    }

    #[test]
    fn linked_worktree_adds_its_git_common_dir_once() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let main_git = home.join("repo/.git");
        let worktree = home.join("worktrees/feat-1");
        init_linked_worktree(&main_git, "feat-1", &worktree);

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
        init_git_dir(&home.join(".git"));

        // Subdirectory below `$HOME` does not inherit `$HOME/.git`.
        let plain_sub = home.join("scratch");
        fs::create_dir_all(&plain_sub).unwrap();
        assert!(extra_add_dir_args(&plain_sub, Some(&home), &[]).is_empty());

        // Regular repo root adds nothing; subdirectory adds enclosing `.git`.
        let repo = home.join("repo");
        init_git_dir(&repo.join(".git"));
        assert!(extra_add_dir_args(&repo, Some(&home), &[]).is_empty());

        let sub = repo.join("packages/app");
        fs::create_dir_all(&sub).unwrap();
        let expected = fs::canonicalize(repo.join(".git")).unwrap();
        assert_eq!(
            extra_add_dir_args(&sub, Some(&home), &[]),
            vec![OsString::from("--add-dir"), expected.into_os_string()]
        );

        // Relative `gitdir:` pointing to a bare repo named `etc` with valid reciprocal pointer works.
        let bare_named_etc = home.join("repos/etc");
        let wt_git = bare_named_etc.join("worktrees/wt");
        let wt = home.join("wt-rel");
        init_git_dir(&bare_named_etc);
        fs::create_dir_all(&wt_git).unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), "gitdir: ../repos/etc/worktrees/wt\n").unwrap();
        fs::write(wt_git.join("HEAD"), "ref: refs/heads/wt\n").unwrap();
        fs::write(wt_git.join("commondir"), "../..\n").unwrap();
        fs::write(wt_git.join("gitdir"), "../../../../wt-rel/.git\n").unwrap();
        let expected_bare = fs::canonicalize(&bare_named_etc).unwrap();
        assert_eq!(
            extra_add_dir_args(&wt, Some(&home), &[]),
            vec![OsString::from("--add-dir"), expected_bare.into_os_string()]
        );
    }

    #[test]
    fn refuses_home_incomplete_metadata_and_inconsistent_worktree_links() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let worktree = home.join("worktree");
        fs::create_dir_all(&worktree).unwrap();

        // Fake `HEAD` in home or directory with only `objects/` is rejected.
        fs::write(home.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", home.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());

        let only_objects = root.path().join("only-objects");
        fs::create_dir_all(only_objects.join("objects")).unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", only_objects.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());

        // Linked worktree missing reciprocal `gitdir` back-pointer is rejected.
        let main_git = home.join("repo/.git");
        init_git_dir(&main_git);
        let orphan_wt = main_git.join("worktrees/orphan");
        fs::create_dir_all(&orphan_wt).unwrap();
        fs::write(orphan_wt.join("HEAD"), "ref: refs/heads/orphan\n").unwrap();
        fs::write(orphan_wt.join("commondir"), "../..\n").unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", orphan_wt.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());

        // Reciprocal `gitdir` pointing to a DIFFERENT worktree is rejected.
        let other_wt = home.join("other-worktree");
        fs::create_dir_all(&other_wt).unwrap();
        fs::write(other_wt.join(".git"), "gitdir: dummy\n").unwrap();
        fs::write(
            orphan_wt.join("gitdir"),
            format!("{}\n", other_wt.join(".git").display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());

        // `commondir` pointing to an unrelated repo whose `worktrees/` does not own `gitdir` is rejected.
        let unrelated_git = home.join("unrelated/.git");
        init_git_dir(&unrelated_git);
        fs::create_dir_all(unrelated_git.join("worktrees")).unwrap();
        let fake_wt = home.join("elsewhere/wt");
        fs::create_dir_all(&fake_wt).unwrap();
        fs::write(fake_wt.join("HEAD"), "ref: refs/heads/fake\n").unwrap();
        fs::write(
            fake_wt.join("commondir"),
            format!("{}\n", unrelated_git.display()),
        )
        .unwrap();
        fs::write(
            fake_wt.join("gitdir"),
            format!("{}\n", worktree.join(".git").display()),
        )
        .unwrap();
        fs::write(
            worktree.join(".git"),
            format!("gitdir: {}\n", fake_wt.display()),
        )
        .unwrap();
        assert!(extra_add_dir_args(&worktree, Some(&home), &[]).is_empty());
    }

    #[test]
    fn supports_separated_gitdir_reftable_packed_refs_and_validates_head_format() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");

        // Standalone `.git` file (submodule / separated gitdir) requires matching `[core] worktree`.
        let sub_wt = home.join("app/sub");
        let sub_git = home.join("app/.git/modules/sub");
        fs::create_dir_all(&sub_wt).unwrap();
        fs::create_dir_all(sub_git.join("objects")).unwrap();
        fs::create_dir_all(sub_git.join("reftable")).unwrap();
        fs::write(sub_git.join("HEAD"), format!("{}\n", "a".repeat(40))).unwrap();
        fs::write(sub_wt.join(".git"), "gitdir: ../.git/modules/sub\n").unwrap();
        // Without `[core] worktree` -> rejected.
        assert!(extra_add_dir_args(&sub_wt, Some(&home), &[]).is_empty());
        // With wrong `worktree` -> rejected.
        fs::write(sub_git.join("config"), "[core]\n\tworktree = ../other\n").unwrap();
        assert!(extra_add_dir_args(&sub_wt, Some(&home), &[]).is_empty());
        // With matching reciprocal `worktree` -> accepted (also exercises `reftable/` + SHA-1 HEAD).
        fs::write(
            sub_git.join("config"),
            "[core]\n\tworktree = ../../../sub\n",
        )
        .unwrap();
        let expected_sub = fs::canonicalize(&sub_git).unwrap();
        assert_eq!(
            extra_add_dir_args(&sub_wt, Some(&home), &[]),
            vec![OsString::from("--add-dir"), expected_sub.into_os_string()]
        );

        // `packed-refs` + 64-char SHA-256 detached HEAD is accepted.
        let sha256_repo = home.join("sha256-repo");
        let sha256_git = sha256_repo.join(".git");
        let sha256_sub = sha256_repo.join("nested");
        fs::create_dir_all(sha256_git.join("objects")).unwrap();
        fs::write(sha256_git.join("packed-refs"), "# pack-refs\n").unwrap();
        fs::write(sha256_git.join("HEAD"), format!("{}\n", "f".repeat(64))).unwrap();
        fs::create_dir_all(&sha256_sub).unwrap();
        let expected_sha256 = fs::canonicalize(&sha256_git).unwrap();
        assert_eq!(
            extra_add_dir_args(&sha256_sub, Some(&home), &[]),
            vec![
                OsString::from("--add-dir"),
                expected_sha256.into_os_string()
            ]
        );

        // Malformed HEAD values fail closed.
        for bad_head in [
            "ref: ../escape\n",
            "ref: refs/heads/a b\n",
            "not-a-sha\n",
            "\n",
        ] {
            fs::write(sha256_git.join("HEAD"), bad_head).unwrap();
            assert!(
                extra_add_dir_args(&sha256_sub, Some(&home), &[]).is_empty(),
                "bad HEAD should fail closed: {bad_head:?}"
            );
        }
    }
}
