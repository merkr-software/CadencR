//! Which paths hold credentials or CadencR's database, including the paths a
//! glob can match and the directories that contain them.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};

use super::context::PathContext;
use super::env::PathEnv;
use super::fs_path::{lexical_normalize, path_starts_with};
use super::protected::{READ_SENSITIVE_HOME_ENTRIES, SENSITIVE_HOME_DIRS, SENSITIVE_HOME_FILES};
use super::resolve::{expand_word, resolve_target, ResolvedTarget};

const MAX_PATTERN_BYTES: usize = 4096;

const KNOWN_VARIABLES: &[&str] = &[
    "$HOME",
    "${HOME}",
    "$TMPDIR",
    "${TMPDIR}",
    "$USER",
    "${USER}",
    "$PWD",
    "${PWD}",
];

/// Whether reading or touching `target` accesses sensitive credentials or secrets.
pub(crate) fn is_sensitive_read_target(target: &ResolvedTarget, ctx: &PathContext<'_>) -> bool {
    target.follow_paths().any(|path| {
        // The public half of a key pair.
        if path.extension().is_some_and(|ext| ext == "pub") {
            return false;
        }
        ctx.env.touches_cadencr_db(path)
            || ctx.env.is_under_home_entry(path, SENSITIVE_HOME_DIRS)
            || ctx.env.is_under_home_entry(path, SENSITIVE_HOME_FILES)
            || ctx
                .env
                .is_under_home_entry(path, READ_SENSITIVE_HOME_ENTRIES)
            || (!ctx.is_in_workspace(path)
                && path
                    .file_name()
                    .and_then(OsStr::to_str)
                    .is_some_and(is_environment_file))
    })
}

/// Whether the shell word `raw` names a secret, or is a glob that can match one.
pub(crate) fn is_sensitive_read_path(raw: &str, cwd: &Path, ctx: &PathContext<'_>) -> bool {
    if is_sensitive_read_target(&resolve_target(raw, cwd, ctx.env), ctx) {
        return true;
    }
    if raw.len() > MAX_PATTERN_BYTES {
        return true;
    }
    // What a variable holds may complete the name of a secret.
    let written = raw;
    let raw = &unknown_parts_as_globs(raw);
    if raw != written && is_sensitive_read_target(&resolve_target(raw, cwd, ctx.env), ctx) {
        return true;
    }
    if !raw.contains(['*', '?', '[']) {
        return false;
    }
    // A bare variable names nothing in particular.
    if raw.trim_matches(['*', '/', '.']).is_empty() {
        return false;
    }
    let Some(expanded) = expand_word(raw, ctx.env) else {
        return false;
    };
    let pattern = lexical_normalize(&cwd.join(expanded));
    if secret_paths(ctx.env).any(|secret| glob_reaches(&pattern, &secret)) {
        return true;
    }
    !ctx.is_in_workspace(&pattern)
        && pattern
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| component_matches(name, ".env"))
}

/// `.env`, `.env.local`, `.envrc`, but not the samples made to be shared.
fn is_environment_file(name: &str) -> bool {
    let is_sample = [".example", ".sample", ".template", ".dist"]
        .iter()
        .any(|suffix| name.ends_with(suffix));
    matches!(name, ".env" | ".envrc") || (name.starts_with(".env.") && !is_sample)
}

/// `~/.ssh/$KEY` as `~/.ssh/*`, keeping the variables the path rules know.
fn unknown_parts_as_globs(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find(['$', '`']) {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let known = KNOWN_VARIABLES.iter().find(|name| {
            rest.strip_prefix(**name).is_some_and(|after| {
                name.ends_with('}') || !after.starts_with(|c: char| c.is_alphanumeric() || c == '_')
            })
        });
        if let Some(name) = known {
            out.push_str(name);
            rest = &rest[name.len()..];
            continue;
        }
        let length = if rest.starts_with("${HOME") {
            // `${HOME%/}` is still the home directory.
            out.push('~');
            rest.find('}').map_or(rest.len(), |end| end + 1)
        } else {
            out.push('*');
            expansion_length(rest)
        };
        rest = &rest[length..];
    }
    out.push_str(rest);
    out
}

fn expansion_length(text: &str) -> usize {
    let closing = |open: &str, close: char| {
        text.strip_prefix(open).map(|rest| {
            rest.rfind(close)
                .map_or(text.len(), |at| open.len() + at + 1)
        })
    };
    closing("$(", ')')
        .or_else(|| closing("`", '`'))
        .or_else(|| {
            text.strip_prefix("${")
                .map(|rest| rest.find('}').map_or(text.len(), |at| at + 3))
        })
        .unwrap_or_else(|| {
            let name = &text[1..];
            1 + name
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(name.len())
        })
}

/// Whether the directory `raw` contains secrets, so reading it whole reads them.
pub(crate) fn contains_secrets(raw: &str, cwd: &Path, ctx: &PathContext<'_>) -> bool {
    let target = resolve_target(raw, cwd, ctx.env);
    let holds = target
        .follow_paths()
        .any(|dir| secret_paths(ctx.env).any(|secret| path_starts_with(&secret, dir)));
    holds
}

fn secret_paths(env: &PathEnv) -> impl Iterator<Item = PathBuf> + '_ {
    env.home_variants()
        .flat_map(|home| {
            SENSITIVE_HOME_DIRS
                .iter()
                .chain(SENSITIVE_HOME_FILES)
                .chain(READ_SENSITIVE_HOME_ENTRIES)
                .map(move |entry| home.join(entry))
        })
        .chain(env.cadencr_db_dirs().iter().cloned())
}

/// Whether `pattern` can match `secret` itself or something inside it.
fn glob_reaches(pattern: &Path, secret: &Path) -> bool {
    let mut globs = pattern.components();
    for part in secret.components() {
        match globs.next() {
            Some(Component::Normal(glob)) => {
                let (Some(glob), Some(name)) = (glob.to_str(), part.as_os_str().to_str()) else {
                    return false;
                };
                if glob == "**" {
                    return true;
                }
                if !component_matches(glob, name) {
                    return false;
                }
            }
            Some(other) if other == part => {}
            _ => return false,
        }
    }
    true
}

/// Shell glob matching of one path component. A leading dot is only matched by
/// a dot. A `[...]` class matches any one character: this only has to be wide.
fn component_matches(glob: &str, name: &str) -> bool {
    if name.starts_with('.') && !glob.starts_with(['.', '[']) {
        return false;
    }
    let glob: Vec<char> = simplify_classes(glob).to_lowercase().chars().collect();
    let name: Vec<char> = name.to_lowercase().chars().collect();
    // One row of the usual wildcard matching table per glob character.
    let mut reachable = vec![false; name.len() + 1];
    reachable[0] = true;
    for &g in &glob {
        let mut next = vec![false; name.len() + 1];
        for idx in 0..=name.len() {
            next[idx] = match g {
                '*' => reachable[idx] || (idx > 0 && next[idx - 1]),
                '?' => idx > 0 && reachable[idx - 1],
                other => idx > 0 && reachable[idx - 1] && name[idx - 1] == other,
            };
        }
        reachable = next;
    }
    reachable[name.len()]
}

fn simplify_classes(glob: &str) -> String {
    let mut out = String::with_capacity(glob.len());
    let mut rest = glob;
    while let Some(open) = rest.find('[') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        // `[]a]` contains a closing bracket as its first member.
        let skip = after.chars().next().map_or(0, char::len_utf8);
        match after.get(skip..).and_then(|tail| tail.find(']')) {
            Some(close) => {
                out.push('?');
                rest = &after[skip + close + 1..];
            }
            None => {
                out.push('[');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::component_matches;

    #[test]
    fn matches_components_like_a_shell() {
        for (glob, name, expected) in [
            (".ss*", ".ssh", true),
            (".s?h", ".ssh", true),
            (".[s]sh", ".ssh", true),
            ("*", ".ssh", false),
            ("*", "gh", true),
            (".*", ".netrc", true),
            (".SSH", ".ssh", true),
            ("*.pdf", "a.txt", false),
        ] {
            assert_eq!(component_matches(glob, name), expected, "{glob} {name}");
        }
    }
}
