//! Protected-target and workspace-safety verification for inline script bodies.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::access::AccessMode;

use super::super::paths::{
    delete_deny_reason, is_inside_workspace_or_tmp, is_safe_dev_target, is_sensitive_read_target,
    protected_write_target, resolve_target, EvalVerdict, PathContext, PathEnv,
};
use super::scan::{leading_path_before_method, leading_static_path_args};

pub(super) const DELETE_MARKERS: &[&str] = &[
    "rmtree(",
    "rmsync(",
    "rmdirsync(",
    "fs.rm(",
    "promises.rm(",
    "rm_rf(",
    "rm_r(",
    "remove_tree(",
    "os.remove(",
    "os.rmdir(",
    "unlinksync(",
    ".unlink(",
    "deno.remove(",
    "deno.removesync(",
    "file.delete(",
];

pub(super) const MOVE_MARKERS: &[&str] =
    &["shutil.move(", "os.rename(", "os.replace(", "fs.rename"];

pub(super) const WRITE_MARKERS: &[&str] = &[
    "write_text(",
    "write_bytes(",
    "writefilesync(",
    "writefile(",
    "appendfilesync(",
    "appendfile(",
    "createwritestream(",
    "bun.write(",
    "deno.write",
    "shutil.copy",
    "shutil.move(",
    "os.rename(",
    "os.replace(",
    "os.truncate(",
    "fs.copyfile",
    "fs.rename",
    "fs.truncate",
    "sqlite3.connect(",
    "better-sqlite3",
    "file_put_contents(",
    "file.write(",
    "chmod(",
    "chown(",
];

const TWO_PATH_WRITE_MARKERS: &[&str] = &[
    "shutil.copy",
    "shutil.move(",
    "os.rename(",
    "os.replace(",
    "fs.copyfile",
    "fs.rename",
];

pub(super) const HOME_MARKERS: &[&str] = &[
    "expanduser",
    "homedir",
    "path.home()",
    "\"~\"",
    "'~'",
    "\"~/\"",
    "'~/'",
    "environ[\"home\"]",
    "environ['home']",
    "environ.get(\"home\"",
    "environ.get('home'",
    "process.env.home",
];

pub(super) fn has_delete_marker(lower: &str) -> bool {
    DELETE_MARKERS.iter().any(|m| lower.contains(m))
        || (lower.contains("from os import")
            && ["remove(", "unlink(", "rmdir("]
                .iter()
                .any(|m| lower.contains(m)))
}

pub(super) fn has_move_marker(lower: &str) -> bool {
    MOVE_MARKERS.iter().any(|m| lower.contains(m))
}

pub(super) fn collect_script_path_candidates(
    has_home: bool,
    has_xdg: bool,
    literals: &[String],
    extra_args: &[String],
    env: &PathEnv,
) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    let mut push = |value: String| {
        if !value.is_empty() && !value.contains('\n') && seen.insert(value.clone()) {
            candidates.push(value);
        }
    };
    for lit in literals.iter().chain(extra_args) {
        push(lit.clone());
    }
    let mut bases: Vec<PathBuf> = Vec::new();
    if has_home {
        if let Some(home) = env.home.as_deref() {
            bases.push(home.to_path_buf());
        }
    }
    if has_xdg {
        if let Some(xdg) = env.xdg_data_home.as_deref() {
            bases.push(xdg.to_path_buf());
        } else if let Some(home) = env.home.as_deref() {
            bases.push(home.join(".local/share"));
        }
    }
    // Join runs of up to 4 adjacent relative path segments onto home/xdg bases
    // so calls like `path.join(os.homedir(), ".local", "share", "cadencr", "database")`
    // resolve to protected paths.
    for base in &bases {
        for start in 0..literals.len() {
            let mut acc = base.clone();
            for offset in 0..4 {
                let Some(seg) = literals.get(start + offset) else {
                    break;
                };
                let seg = seg.trim_start_matches('/');
                if seg.is_empty() || seg.contains('\n') {
                    break;
                }
                acc.push(seg);
                push(acc.to_string_lossy().into_owned());
            }
        }
    }
    candidates
}

/// Resolve each unique candidate once, returning hard-`Deny` immediately or
/// latching `sensitive_read` for `AutoReview`.
pub(super) fn check_candidates_once(
    candidates: &[String],
    check_delete: bool,
    check_write: bool,
    access: AccessMode,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> EvalVerdict {
    let mut sensitive_read = false;
    for raw in candidates {
        let target = resolve_target(raw, cwd, ctx.env);
        if check_delete && raw.trim() != "/" {
            if let Some(reason) = delete_deny_reason(&target, raw, ctx.env, false) {
                return EvalVerdict::Deny(reason);
            }
        }
        if check_write {
            if let Some(reason) = protected_write_target(&target, raw, ctx.env) {
                return EvalVerdict::Deny(reason);
            }
        }
        if !sensitive_read
            && access == AccessMode::AutoReview
            && is_sensitive_read_target(&target, ctx)
        {
            sensitive_read = true;
        }
    }
    EvalVerdict::from_ask(sensitive_read)
}

pub(super) fn delete_targets_safely_established(
    code: &str,
    lower: &str,
    has_home_or_xdg: bool,
    access: AccessMode,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    if has_home_or_xdg {
        return false;
    }
    let extra: &[&str] = if lower.contains("from os import") {
        &["remove(", "unlink(", "rmdir("]
    } else {
        &[]
    };
    for marker in DELETE_MARKERS.iter().chain(extra) {
        for (start, _) in lower.match_indices(marker) {
            let after = &code[start + marker.len()..];
            let Some(args) = leading_static_path_args(after, 1) else {
                return false;
            };
            let target = resolve_target(&args[0], cwd, ctx.env);
            if target.unresolved {
                return false;
            }
            if access == AccessMode::AutoReview && !is_inside_workspace_or_tmp(&target, ctx, false)
            {
                return false;
            }
        }
    }
    true
}

pub(super) fn write_targets_safely_established(
    code: &str,
    lower: &str,
    has_home_or_xdg: bool,
    has_mutating_open: bool,
    access: AccessMode,
    cwd: &Path,
    ctx: &PathContext<'_>,
) -> bool {
    if has_home_or_xdg {
        return false;
    }
    let open_markers: &[&str] = if has_mutating_open {
        &["open(", "opensync(", "file.open("]
    } else {
        &[]
    };
    for marker in WRITE_MARKERS.iter().chain(open_markers) {
        for (start, _) in lower.match_indices(marker) {
            let Some(path_args) = extract_write_call_paths(code, start, marker) else {
                return false;
            };
            for raw in path_args {
                let target = resolve_target(&raw, cwd, ctx.env);
                if target.unresolved {
                    return false;
                }
                if access == AccessMode::AutoReview
                    && !is_safe_dev_target(&target)
                    && !is_inside_workspace_or_tmp(&target, ctx, true)
                {
                    return false;
                }
            }
        }
    }
    true
}

fn extract_write_call_paths(code: &str, start: usize, marker: &str) -> Option<Vec<String>> {
    let after = &code[start + marker.len()..];
    if matches!(marker, "write_text(" | "write_bytes(") {
        return leading_path_before_method(code, start).map(|p| vec![p]);
    }
    let slice = if marker.ends_with('(') {
        after
    } else {
        after.find('(').map_or("", |p| &after[p + 1..])
    };
    let count = if TWO_PATH_WRITE_MARKERS.contains(&marker) {
        2
    } else {
        1
    };
    leading_static_path_args(slice, count)
}
