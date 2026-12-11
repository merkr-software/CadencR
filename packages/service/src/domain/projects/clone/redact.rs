//! Diagnostics leave the service only through [`redact`]: git, ssh, curl or a
//! credential helper can echo a URL with its user info or query, a token, or
//! an `Authorization` header, and a clone error travels to other machines.

use std::sync::LazyLock;

use regex_lite::Regex;

const MASK: &str = "***";

struct Rule {
    pattern: Regex,
    replacement: &'static str,
}

fn rule(pattern: &str, replacement: &'static str) -> Rule {
    Rule {
        pattern: Regex::new(pattern).expect("valid redaction pattern"),
        replacement,
    }
}

static RULES: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    vec![
        // User info of any URL: `https://user:token@host` → `https://***@host`.
        rule(r#"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s@'"]+@"#, "${1}***@"),
        // The query of any URL (`?private_token=…`).
        rule(
            r#"(?i)\b([a-z][a-z0-9+.-]*://[^\s?#'"]*)\?[^\s'"]*"#,
            "${1}?***",
        ),
        // `Authorization: Bearer x`, `Proxy-Authorization: Basic x`.
        rule(
            r"(?i)\b((?:proxy-)?authorization\s*[:=]\s*)(?:[a-z]+\s+)?\S+",
            "${1}***",
        ),
        rule(r"(?i)\b(bearer|basic)\s+[a-z0-9._~+/=-]{8,}", "${1} ***"),
        // `password=x`, `token: x` and the like.
        rule(
            r"(?i)\b(password|passwd|pwd|token|secret|private_token|access_token|api_key|apikey)(\s*[:=]\s*)\S+",
            "${1}${2}***",
        ),
        // Well-known token shapes.
        rule(
            r"\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,})\b",
            MASK,
        ),
    ]
});

/// `text` with every credential-like part masked, `secrets` (the values the
/// request carried) first: longest first, so a username that is part of the
/// password does not leave the password's rest behind.
pub fn redact(text: &str, secrets: &[String]) -> String {
    let mut secrets: Vec<String> = secrets
        .iter()
        .filter(|secret| secret.len() >= 3)
        .cloned()
        .collect();
    secrets.sort_by(|left, right| right.len().cmp(&left.len()).then_with(|| left.cmp(right)));
    let mut text = crate::shared::cli_stderr::mask(text, &secrets);
    for rule in RULES.iter() {
        text = rule
            .pattern
            .replace_all(&text, rule.replacement)
            .into_owned();
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_like_text_is_masked() {
        let cases = [
            (
                "fatal: unable to access 'https://me:hunter2@git.corp/o/r.git/': 403",
                "fatal: unable to access 'https://***@git.corp/o/r.git/': 403",
            ),
            (
                "fatal: repository 'https://gitlab.example/g/r.git?private_token=abc123' not found",
                "fatal: repository 'https://gitlab.example/g/r.git?***' not found",
            ),
            (
                "> Authorization: Bearer abc.def.ghi",
                "> Authorization: ***",
            ),
            ("token=ghp_x password: s3cret", "token=*** password: ***"),
            (
                "remote: leaked ghp_abcdefghijklmnopqrstuvwxyz0123 here",
                "remote: leaked *** here",
            ),
            ("using glpat-abcdefghijklmnop1234", "using ***"),
            (
                "Cloning into 'r'...\nfatal: Could not read from remote repository.",
                "Cloning into 'r'...\nfatal: Could not read from remote repository.",
            ),
            (
                "ssh: connect to host 10.0.0.1 port 22: No route to host",
                "ssh: connect to host 10.0.0.1 port 22: No route to host",
            ),
        ];
        for (text, expected) in cases {
            assert_eq!(redact(text, &[]), expected, "{text}");
        }
    }

    #[test]
    fn a_secret_inside_another_is_masked_whole() {
        let secrets = vec!["abc".to_string(), "abcdef".to_string()];
        assert_eq!(
            redact("user abc pass abcdef", &secrets),
            "user ••• pass •••"
        );
    }

    #[test]
    fn the_requests_own_secrets_are_masked_wherever_they_appear() {
        let secrets = vec!["s3cr3t-value".to_string(), "ab".to_string()];
        assert_eq!(
            redact("helper said s3cr3t-value; ab stays", &secrets),
            "helper said •••; ab stays"
        );
    }
}
