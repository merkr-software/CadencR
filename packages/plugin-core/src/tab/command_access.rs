//! How far one entry of `commands` reaches: which arguments it accepts
//! (`allowed_args`) and whether it may keep running (`long_running`).
//!
//! `allowed_args` lists the beginnings a command line may have, word for word:
//! `[["ec2", "describe-instances"]]` accepts `aws ec2 describe-instances
//! --region eu-west-3` and refuses `aws iam create-user`. It narrows programs
//! that take a subcommand. What follows an accepted beginning stays the
//! plugin's choice, so it is not a sandbox, least of all for a program whose
//! options run other programs (`ssh -o ProxyCommand=…`).

use std::collections::BTreeSet;

use serde::Serialize;

use super::issues::{TabFindings, TabIssueCode as Code};
use super::manifest::TabCommand;

pub const MAX_ALLOWED_ARGS: usize = 64;
pub const MAX_ALLOWED_WORDS: usize = 16;
pub const MAX_ALLOWED_WORD_CHARS: usize = 256;

impl TabCommand {
    /// Whether a command line of this program may carry `args`.
    pub fn allows(&self, args: &[String]) -> bool {
        self.allowed_args
            .as_ref()
            .is_none_or(|allowed| allowed.iter().any(|prefix| args.starts_with(prefix)))
    }

    /// What consent covers beyond the program's name; `None` when it adds
    /// nothing, so a manifest without these keys keeps its hash.
    pub(super) fn canonical_access(&self) -> Option<CanonicalCommandAccess<'_>> {
        let allowed_args = self.allowed_args.as_ref().map(|allowed| {
            let mut allowed: Vec<&[String]> = allowed.iter().map(Vec::as_slice).collect();
            allowed.sort_unstable();
            allowed
        });
        (allowed_args.is_some() || self.long_running).then_some(CanonicalCommandAccess {
            allowed_args,
            long_running: self.long_running,
        })
    }
}

/// One command's reach as the permissions hash sees it (`hash.rs`).
#[derive(Serialize)]
pub(crate) struct CanonicalCommandAccess<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    allowed_args: Option<Vec<&'a [String]>>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    long_running: bool,
}

pub(super) fn validate(command: &TabCommand, field: &str, page: bool, findings: &mut TabFindings) {
    if command.long_running && !page {
        findings.error(
            Code::CommandLongRunningUnavailable,
            format!("{field}.long_running"),
            "only a page can keep a command running; a tab ships a backend for that",
        );
    }
    let Some(allowed) = &command.allowed_args else {
        return;
    };
    let field = format!("{field}.allowed_args");
    if !(1..=MAX_ALLOWED_ARGS).contains(&allowed.len()) {
        findings.error(
            Code::CommandArgsInvalid,
            field.as_str(),
            format!("list 1–{MAX_ALLOWED_ARGS} beginnings, or leave the key out to accept any arguments"),
        );
    }
    let mut seen = BTreeSet::new();
    for (index, words) in allowed.iter().enumerate() {
        if !words_ok(words) {
            findings.error(
                Code::CommandArgsInvalid,
                format!("{field}[{index}]"),
                format!("must be 1–{MAX_ALLOWED_WORDS} words of 1–{MAX_ALLOWED_WORD_CHARS} characters, without control characters"),
            );
        } else if !seen.insert(words) {
            findings.error(
                Code::CommandArgsInvalid,
                format!("{field}[{index}]"),
                "is listed twice",
            );
        }
    }
}

fn words_ok(words: &[String]) -> bool {
    (1..=MAX_ALLOWED_WORDS).contains(&words.len())
        && words.iter().all(|word| {
            (1..=MAX_ALLOWED_WORD_CHARS).contains(&word.chars().count())
                && !word.chars().any(char::is_control)
        })
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::tab::test_support::{codes, manifest};
    use crate::tab::{validate_manifest, TabManifest};

    fn page(command: Value) -> TabManifest {
        manifest(json!({
            "schema_version": 2,
            "tab": null,
            "contributes": {"page": {"label": "Servers"}},
            "permissions": [],
            "configuration": [],
            "commands": [command],
        }))
    }

    fn aws(access: Value) -> Value {
        let mut command = json!({"program": "aws", "reasoning": "Manages your servers."});
        for (key, value) in access.as_object().unwrap() {
            command[key] = value.clone();
        }
        command
    }

    fn words(line: &str) -> Vec<String> {
        line.split_whitespace().map(str::to_string).collect()
    }

    #[test]
    fn arguments_must_start_like_one_of_the_declared_lines() {
        let manifest = page(aws(json!({"allowed_args": [
            ["ec2", "describe-instances"],
            ["ssm", "start-session"],
        ]})));
        assert!(validate_manifest(&manifest).is_valid());
        let command = manifest.command("aws").unwrap();
        assert!(command.allows(&words("ec2 describe-instances")));
        assert!(command.allows(&words("ec2 describe-instances --region eu-west-3")));
        for refused in [
            "",
            "ec2",
            "ec2 terminate-instances",
            "ec2 describe-instances-extra",
            "--debug ec2 describe-instances",
            "iam create-user",
        ] {
            assert!(!command.allows(&words(refused)), "{refused}");
        }
        assert!(page(aws(json!({}))).commands[0].allows(&words("iam create-user")));
    }

    #[test]
    fn an_unusable_list_is_refused() {
        let long = "x".repeat(MAX_ALLOWED_WORD_CHARS + 1);
        for allowed in [
            json!([]),
            json!([[]]),
            json!([[""]]),
            json!([["ec2\n"]]),
            json!([[long]]),
            json!([vec!["x"; MAX_ALLOWED_WORDS + 1]]),
            json!([["ec2"], ["ec2"]]),
            json!((0..=MAX_ALLOWED_ARGS)
                .map(|n| [n.to_string()])
                .collect::<Vec<_>>()),
        ] {
            let findings = validate_manifest(&page(aws(json!({ "allowed_args": allowed }))));
            assert_eq!(
                codes(&findings.errors),
                ["COMMAND_ARGS_INVALID"],
                "{allowed}"
            );
        }
    }

    #[test]
    fn only_a_page_keeps_a_command_running() {
        assert!(validate_manifest(&page(aws(json!({"long_running": true})))).is_valid());
        let tab = manifest(json!({"commands": [aws(json!({"long_running": true}))]}));
        assert_eq!(
            codes(&validate_manifest(&tab).errors),
            ["COMMAND_LONG_RUNNING_UNAVAILABLE"]
        );
        let narrowed = manifest(json!({"commands": [aws(json!({"allowed_args": [["ec2"]]}))]}));
        assert!(validate_manifest(&narrowed).is_valid(), "tabs may narrow");
    }

    #[test]
    fn what_a_command_may_do_is_part_of_the_consent() {
        let hash = |access| page(aws(access)).permissions_hash();
        let any = hash(json!({}));
        assert_eq!(any, hash(json!({"long_running": false})), "as before");
        let two = hash(json!({"allowed_args": [["ec2"], ["ssm"]]}));
        assert_eq!(two, hash(json!({"allowed_args": [["ssm"], ["ec2"]]})));
        let hashes: BTreeSet<String> = [
            any,
            two,
            hash(json!({"allowed_args": [["ec2"]]})),
            hash(json!({"allowed_args": [["ec2", "ssm"]]})),
            hash(json!({"long_running": true})),
            hash(json!({"allowed_args": [["ec2"]], "long_running": true})),
        ]
        .into();
        assert_eq!(hashes.len(), 6, "each one asks again");
    }
}
