//! Verdict on the files inline code changes.

use std::path::{Path, PathBuf};

use crate::access::AccessMode;

use super::super::paths::{
    delete_deny_reason, evaluate_delete_target, evaluate_write_target, is_sensitive_read_path,
    protected_write_target, resolve_target, EvalVerdict, PathContext, PathEnv,
};
use super::calls::{Effect, FileChanges};
use super::source::{Literal, Source};
use super::values::{Range, Values};

pub(super) const HOME_MARKERS: &[&str] = &[
    "expanduser",
    "homedir",
    "path.home()",
    "dir.home",
    "\"~\"",
    "'~'",
    "\"~/\"",
    "'~/'",
    "environ[\"home\"]",
    "environ['home']",
    "environ.get(\"home\"",
    "environ.get('home'",
    "getenv(\"home\"",
    "getenv('home'",
    "env[\"home\"]",
    "env['home']",
    "env{home}",
    "process.env.home",
];

const MAX_CANDIDATES: usize = 512;

pub(super) struct Place<'a> {
    pub(super) access: AccessMode,
    pub(super) cwd: &'a Path,
    pub(super) cwd_unknown: bool,
    pub(super) ctx: &'a PathContext<'a>,
}

/// Literals of the code as paths, also joined to the home directory when the
/// code asks for it. `None` when there are too many to look at.
pub(super) fn path_literals(raw: &str, literals: &[Literal], env: &PathEnv) -> Option<Vec<String>> {
    let lower = raw.to_ascii_lowercase();
    let mut out: Vec<String> = literals
        .iter()
        .map(|literal| literal.value.clone())
        .filter(|value| !value.is_empty() && !value.contains('\n'))
        .collect();
    let mut bases: Vec<PathBuf> = Vec::new();
    if HOME_MARKERS.iter().any(|marker| lower.contains(marker)) {
        bases.extend(env.home.clone());
    }
    if lower.contains("xdg_data_home") {
        let default = || env.home.as_deref().map(|home| home.join(".local/share"));
        bases.extend(env.xdg_data_home.clone().or_else(default));
    }
    // `join(homedir(), ".local", "share")`: runs of up to four literals.
    for base in &bases {
        for start in 0..literals.len() {
            let mut path = base.clone();
            for literal in literals[start..].iter().take(4) {
                let segment = literal.value.trim_start_matches('/');
                if segment.is_empty() || segment.contains('\n') {
                    break;
                }
                path.push(segment);
                out.push(path.to_string_lossy().into_owned());
            }
            if out.len() > MAX_CANDIDATES {
                return None;
            }
        }
    }
    (out.len() <= MAX_CANDIDATES).then_some(out)
}

pub(super) fn evaluate_file_changes(
    changes: &FileChanges,
    source: &Source<'_>,
    values: &Values<'_>,
    place: &Place<'_>,
) -> EvalVerdict {
    let mut ask_user = changes.unknown;
    for (effect, range) in &changes.targets {
        let Some(path) = values.path(*range) else {
            ask_user = true;
            if let Some(reason) = protected_origin(*effect, *range, source, values, place) {
                return EvalVerdict::Deny(reason);
            }
            continue;
        };
        let Some(path) = database_file(&path) else {
            continue;
        };
        if path.trim().is_empty() || (place.cwd_unknown && !path.starts_with(['/', '~'])) {
            ask_user = true;
            continue;
        }
        let target = resolve_target(path, place.cwd, place.ctx.env);
        let verdict = match effect {
            Effect::Delete => evaluate_delete_target(&target, path, place.access, place.ctx, false),
            Effect::Write => evaluate_write_target(&target, path, true, place.access, place.ctx),
        };
        if let Some(denied) = verdict.fold(&mut ask_user) {
            return denied;
        }
    }
    EvalVerdict::from_ask(ask_user)
}

/// Path of a SQLite URI, or `None` when it cannot be written.
fn database_file(path: &str) -> Option<&str> {
    if path == ":memory:" {
        return None;
    }
    let Some(uri) = path.strip_prefix("file:") else {
        return Some(path);
    };
    let (file, options) = uri.split_once('?').unwrap_or((uri, ""));
    (!options.contains("mode=ro") && !options.contains("mode=memory"))
        .then(|| file.strip_prefix("//").unwrap_or(file))
}

/// Protected path that a target of unknown value is built from.
fn protected_origin(
    effect: Effect,
    range: Range,
    source: &Source<'_>,
    values: &Values<'_>,
    place: &Place<'_>,
) -> Option<String> {
    values.origins(range).into_iter().find_map(|(start, end)| {
        let paths = path_literals(
            &source.raw[start..end],
            source.literals_in(start, end),
            place.ctx.env,
        )?;
        paths
            .iter()
            .filter(|path| path.starts_with(['/', '~']) && !path.trim_matches('/').is_empty())
            .find_map(|path| protected(effect, path, place))
    })
}

fn protected(effect: Effect, path: &str, place: &Place<'_>) -> Option<String> {
    let target = resolve_target(path, place.cwd, place.ctx.env);
    match effect {
        Effect::Delete => delete_deny_reason(&target, path, place.ctx.env, false),
        Effect::Write => protected_write_target(&target, path, place.ctx.env),
    }
}

/// Languages whose calls are not read: any protected path the code names may
/// be what it changes.
pub(super) fn protected_literal(paths: &[String], place: &Place<'_>) -> Option<String> {
    paths
        .iter()
        .find_map(|path| protected(Effect::Delete, path, place))
}

/// The production database is refused wherever code that changes files or
/// starts processes names it, unless it is opened read-only.
pub(super) fn cadencr_database(paths: &[String], place: &Place<'_>) -> Option<String> {
    paths.iter().find_map(|path| {
        let file = database_file(path)?;
        resolve_target(file, place.cwd, place.ctx.env)
            .names_cadencr_db(place.ctx.env)
            .then(|| format!("modifying CadencR's production database (`{file}`) is forbidden"))
    })
}

pub(super) fn names_secret(paths: &[String], place: &Place<'_>) -> bool {
    paths
        .iter()
        .any(|path| is_sensitive_read_path(path, place.cwd, place.ctx))
}
