//! `contributes.page`: a plugin shown as a CadencR page (`docs/CUSTOM_TABS.md` §11).
//!
//! A page sits beside Schedules and Marketplace in the sidebar. It belongs to
//! the workspace, not to a conversation: it is granted no project and no
//! feature, so what only makes sense inside one is refused here rather than
//! failing at run time.

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::issues::{TabFindings, TabIssueCode as Code};
use super::manifest::{TabConfigScope, TabManifest};
use super::{PAGE_SCOPES, SCOPES};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct TabPageContribution {
    /// The sidebar entry's text.
    pub label: String,
}

impl TabManifest {
    /// The page this plugin contributes. Such a plugin is only a page: it is
    /// never listed among a conversation's tabs.
    pub fn page(&self) -> Option<&TabPageContribution> {
        self.contributes.as_ref()?.page.as_ref()
    }
}

/// Every page rule but its label's length (`validate.rs`, with the other texts), and the ones that keep page-only permissions off tabs.
pub(super) fn validate(manifest: &TabManifest, findings: &mut TabFindings) {
    validate_scopes(manifest, findings);
    if manifest.page().is_none() {
        return;
    }
    let mut error = |field: &str, message: &str| {
        findings.error(Code::PageContributionInvalid, field, message);
    };
    if manifest.schema_version < 2 {
        error("contributes.page", "requires schema_version 2");
    }
    if manifest.tab.is_some() {
        error(
            "tab",
            "a page is not shown in conversations; ship the tab as a separate plugin member",
        );
    }
    if manifest
        .contributes
        .as_ref()
        .is_some_and(|contributes| contributes.editor.is_some())
    {
        error(
            "contributes.editor",
            "an editor opens in a conversation; a page cannot contribute one",
        );
    }
    if !manifest.commands.is_empty() {
        error(
            "commands",
            "commands run in a conversation's folder; a page has none",
        );
    }
    if manifest.backend.is_some() {
        error("backend", "native backends are not available to pages yet");
    }
    for (index, field) in manifest.configuration.iter().enumerate() {
        if field.scope == TabConfigScope::Project {
            error(
                &format!("configuration[{index}].scope"),
                "a page belongs to the workspace; use \"global\"",
            );
        }
    }
}

/// A scope that needs a conversation is useless to a page, and a page scope
/// would hand a tab more than its own project.
fn validate_scopes(manifest: &TabManifest, findings: &mut TabFindings) {
    let page = manifest.page().is_some();
    for (index, scope) in manifest.permissions.iter().enumerate() {
        let known = SCOPES.contains(&scope.as_str());
        let for_pages = PAGE_SCOPES.contains(&scope.as_str());
        // `workspace:read` is the one scope both can ask for.
        let refused = if page {
            !for_pages
        } else {
            for_pages && scope != "workspace:read"
        };
        if known && refused {
            let message = if page {
                format!(
                    "`{scope}` needs a conversation; a page can use {}",
                    PAGE_SCOPES.join(", ")
                )
            } else {
                format!("`{scope}` is only for pages (contributes.page)")
            };
            findings.error(
                Code::PermissionUnavailable,
                format!("permissions[{index}]"),
                message,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use crate::tab::test_support::{codes, manifest};
    use crate::tab::validate_manifest;

    fn page(overrides: Value) -> Value {
        let mut base = json!({
            "schema_version": 2,
            "tab": null,
            "contributes": {"page": {"label": "Issues"}},
            "permissions": ["projects:read", "issues:read", "conversations:prepare"],
            "configuration": [
                {"key": "site", "type": "origin", "label": "Site", "scope": "global"}
            ]
        });
        for (key, value) in overrides.as_object().unwrap() {
            base[key] = value.clone();
        }
        base
    }

    #[test]
    fn a_workspace_page_is_valid() {
        let manifest = manifest(page(json!({})));
        let findings = validate_manifest(&manifest);
        assert!(findings.is_valid(), "{}", findings.describe_errors());
        assert_eq!(manifest.page().unwrap().label, "Issues");
    }

    #[test]
    fn a_page_may_have_a_name_longer_than_a_label() {
        let name = "Issues of every repository we track";
        let findings = validate_manifest(&manifest(page(json!({ "name": name }))));
        assert!(findings.is_valid(), "{}", findings.describe_errors());
    }

    #[test]
    fn what_needs_a_conversation_is_refused() {
        let cases = [
            json!({"schema_version": 1}),
            json!({"contributes": {"page": {"label": " "}}}),
            json!({"tab": {"label": "Tab"}}),
            json!({"commands": [{"program": "git", "reasoning": "r"}]}),
            json!({"backend": {"protocol": 1, "binary": {"linux-x86_64": "bin/x"}, "reasoning": "r"}}),
            json!({"configuration": [
                {"key": "x", "type": "string", "label": "X", "scope": "project"}
            ]}),
        ];
        for case in cases {
            let findings = validate_manifest(&manifest(page(case.clone())));
            assert_eq!(
                codes(&findings.errors),
                ["PAGE_CONTRIBUTION_INVALID"],
                "{case}"
            );
        }
        let editor = manifest(page(json!({
            "contributes": {"page": {"label": "P"}, "editor": {"label": "E", "open_method": "open"}}
        })));
        assert!(codes(&validate_manifest(&editor).errors).contains(&"PAGE_CONTRIBUTION_INVALID"));
    }

    #[test]
    fn scopes_belong_to_one_side() {
        for scope in ["features:read", "agent:observe", "files:read"] {
            let findings = validate_manifest(&manifest(page(json!({"permissions": [scope]}))));
            assert_eq!(
                codes(&findings.errors),
                ["PERMISSION_UNAVAILABLE"],
                "{scope}"
            );
        }
        for scope in ["projects:read", "issues:read", "conversations:prepare"] {
            let findings = validate_manifest(&manifest(json!({"permissions": [scope]})));
            assert_eq!(
                codes(&findings.errors),
                ["PERMISSION_UNAVAILABLE"],
                "{scope}"
            );
        }
        for overrides in [
            page(json!({"permissions": ["workspace:read"]})),
            json!({"permissions": ["workspace:read"]}),
        ] {
            assert!(validate_manifest(&manifest(overrides)).is_valid());
        }
    }

    #[test]
    fn becoming_a_page_or_renaming_it_asks_for_consent_again() {
        let base = page(json!({"permissions": ["workspace:read"]}));
        let hash = |value: Value| manifest(value).permissions_hash();
        let mut tab = base.clone();
        tab["contributes"] = Value::Null;
        let mut renamed = base.clone();
        renamed["contributes"]["page"]["label"] = json!("Other");
        assert_ne!(hash(base.clone()), hash(tab));
        assert_ne!(hash(base), hash(renamed));
    }
}
