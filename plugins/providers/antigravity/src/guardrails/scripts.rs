//! Inline script inspection (`python -c`, `node -e`, `bun -e`, heredocs),
//! fork-bomb detection, and fallback scanner for unclosed quotes.

use std::path::Path;

use super::paths::PathEnv;

pub(super) const PRIV_ESC_BINS: &[&str] = &[
    "sudo", "su", "doas", "pkexec", "pfexec", "run0", "dzdo", "gsudo", "sudoedit",
];

pub(super) const SCRIPT_RUNNERS: &[&str] = &[
    "python", "python3", "node", "deno", "bun", "ruby", "perl", "php",
];

pub(super) fn is_script_runner(exe: &str) -> bool {
    SCRIPT_RUNNERS.contains(&exe) || exe.starts_with("python3.") || exe.starts_with("python2.")
}

pub(super) fn inline_script_body<'a>(exe: &str, args: &'a [String]) -> Option<&'a str> {
    let flags: &[&str] = match exe {
        e if e == "python"
            || e == "python3"
            || e.starts_with("python3.")
            || e.starts_with("python2.") =>
        {
            &["-c"]
        }
        "node" => &["-e", "--eval"],
        "bun" => &["-e", "eval"],
        "deno" => &["eval"],
        "ruby" | "perl" => &["-e"],
        "php" => &["-r"],
        _ => return None,
    };
    for (idx, arg) in args.iter().enumerate() {
        if flags.contains(&arg.as_str()) {
            return args.get(idx + 1).map(String::as_str);
        }
        for flag in flags {
            if flag.starts_with('-') && !flag.starts_with("--") {
                if let Some(inline) = arg.strip_prefix(flag).filter(|s| !s.is_empty()) {
                    return Some(inline);
                }
            } else if flag.starts_with("--") {
                if let Some(inline) = arg
                    .strip_prefix(flag)
                    .and_then(|s| s.strip_prefix('='))
                    .filter(|s| !s.is_empty())
                {
                    return Some(inline);
                }
            }
        }
    }
    None
}

pub(super) fn hard_deny_inline_script_body(exe: &str, code: &str, env: &PathEnv) -> Option<String> {
    let lower = code.to_ascii_lowercase();
    let spawns_process = [
        "subprocess",
        "os.system",
        "os.popen",
        "execsync",
        "execfile",
        "spawn(",
        "spawnsync",
        "child_process",
        "system(",
        "open3",
        "backtick",
    ]
    .iter()
    .any(|marker| lower.contains(marker));
    if spawns_process {
        for bin in PRIV_ESC_BINS {
            if contains_word(&lower, bin) {
                return Some(format!(
                    "privilege escalation (`{bin}`) inside `{exe}` script is forbidden"
                ));
            }
        }
        if lower.contains("administrator privileges") {
            return Some(format!(
                "privilege escalation inside `{exe}` script is forbidden"
            ));
        }
    }
    let delete_markers = [
        "rmtree(",
        "rmsync(",
        "rmdirsync(",
        "fs.rm(",
        "promises.rm(",
        "rm_rf(",
        "rm_r(",
        "remove_tree(",
        "os.remove(",
        "os.unlink(",
        "os.rmdir(",
    ];
    let home_lower = env
        .home
        .as_deref()
        .and_then(Path::to_str)
        .map(str::to_ascii_lowercase);
    let home_markers = [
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
    for marker in delete_markers {
        for (start, _) in lower.match_indices(marker) {
            let arg_start = lower[start + marker.len()..].trim_start();
            let targets_root = starts_with_root_literal(arg_start);
            let targets_home = home_markers.iter().any(|m| lower.contains(m))
                || home_lower.as_deref().is_some_and(|h| {
                    lower.contains(&format!("\"{h}\""))
                        || lower.contains(&format!("'{h}'"))
                        || lower.contains(&format!("\"{h}/\""))
                        || lower.contains(&format!("'{h}/'"))
                });
            if targets_root || targets_home {
                return Some(format!(
                    "deleting the user's home directory or root inside `{exe}` script is forbidden"
                ));
            }
        }
    }
    None
}

fn starts_with_root_literal(arg: &str) -> bool {
    let trimmed = arg
        .strip_prefix("path(")
        .or_else(|| arg.strip_prefix("pathlib.path("))
        .unwrap_or(arg)
        .trim_start();
    for quote in ['"', '\''] {
        if let Some(rest) = trimmed.strip_prefix(quote) {
            if let Some(after_slash) = rest.strip_prefix('/') {
                if let Some(after_quote) = after_slash.strip_prefix(quote) {
                    let next = after_quote.trim_start().as_bytes().first().copied();
                    if matches!(next, None | Some(b')' | b',')) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

pub(super) fn is_fork_bomb(script: &str) -> bool {
    if !(script.contains('{')
        && script.contains('|')
        && script.contains('&')
        && script.contains(':'))
    {
        return false;
    }
    let compact: String = script.chars().filter(|c| !c.is_whitespace()).collect();
    compact.contains(":(){:|:&};:") || compact.contains("(){:|:&};")
}

pub(super) fn raw_fallback_hard_deny(script: &str) -> Option<String> {
    let lower = script.to_ascii_lowercase();
    for &bin in PRIV_ESC_BINS {
        if bin == "su" {
            continue;
        }
        if contains_word(&lower, bin) {
            return Some(format!(
                "privilege escalation (`{bin}`) is forbidden in Antigravity access modes"
            ));
        }
    }
    None
}

fn contains_word(haystack: &str, needle: &str) -> bool {
    haystack.match_indices(needle).any(|(start, _)| {
        let before_ok = start == 0
            || !haystack[..start]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        let end = start + needle.len();
        let after_ok = end == haystack.len()
            || !haystack[end..]
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        before_ok && after_ok
    })
}
