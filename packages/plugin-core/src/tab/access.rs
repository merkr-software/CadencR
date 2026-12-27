//! What a tab or page asks to be allowed, one entry per line of the consent
//! dialog.
//!
//! The permissions hash (`hash.rs`) answers "is this exactly what the user
//! accepted?" for one tab. These entries answer it for a plugin of several
//! parts: what the user allowed is kept for the plugin, entry by entry, and a
//! part whose entries are all there has nothing left to ask.
//!
//! An entry is compared by its [`AccessItem::key`], so two parts that ask for
//! the same scope or site ask for one thing. Two keys say more than the name
//! the dialog shows: a secret is one entry per place it may be sent to, and a
//! program also says where it runs, because a tab's works in the user's
//! project and a page's does not. Two belong to their part, which their key
//! names, so no part's consent covers another's: a backend, which is a program
//! and not a permission, and a secret, which the user enters for that part.
//! What a part contributes (its page, its editor) reaches nothing by itself and
//! is no entry.

use serde::Serialize;

use super::command_access::CanonicalCommandAccess;
use super::hash::CanonicalBackend;
use super::manifest::{TabCommand, TabConfigField, TabManifest};

/// One thing a tab or page asks for.
pub enum AccessItem<'a> {
    /// Its own page, storage and settings, and the theme: what a part that
    /// lists nothing else still needs the user's agreement for.
    Run,
    Permission(&'a str),
    /// A site it may reach.
    Origin(&'a str),
    /// The setting that names a site the user chooses.
    UserOrigin(&'a TabConfigField),
    /// A secret setting of part `part` and one place it may be sent to: a site,
    /// or the key of the setting that names one. A secret bound to no `origin`
    /// has one entry per site its part may reach.
    Secret {
        part: &'a str,
        field: &'a TabConfigField,
        to: &'a str,
    },
    Command {
        command: &'a TabCommand,
        runs_in: CommandPlace,
    },
    /// The native program of part `part`.
    Backend {
        part: &'a str,
        backend: CanonicalBackend<'a>,
    },
}

/// Where a listed program runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandPlace {
    /// The folder of the conversation a tab is open in: the user's code.
    Conversation,
    /// A page's own folder.
    Page,
}

/// [`AccessItem`] as [`AccessItem::key`] writes it: what is stored on users'
/// machines, so a changed name or field asks them again.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Key<'a> {
    Run,
    Permission(&'a str),
    Origin(&'a str),
    UserOrigin(&'a str),
    Secret {
        part: &'a str,
        key: &'a str,
        origin: &'a str,
    },
    Command {
        program: &'a str,
        runs_in: CommandPlace,
        #[serde(skip_serializing_if = "Option::is_none")]
        access: Option<CanonicalCommandAccess<'a>>,
    },
    Backend {
        part: &'a str,
        program: &'a CanonicalBackend<'a>,
    },
}

impl AccessItem<'_> {
    /// Canonical JSON naming exactly this access.
    pub fn key(&self) -> String {
        let key = match self {
            Self::Run => Key::Run,
            Self::Permission(scope) => Key::Permission(scope),
            Self::Origin(origin) => Key::Origin(origin),
            Self::UserOrigin(field) => Key::UserOrigin(&field.key),
            Self::Secret { part, field, to } => Key::Secret {
                part,
                key: &field.key,
                origin: to,
            },
            Self::Command { command, runs_in } => Key::Command {
                program: &command.program,
                runs_in: *runs_in,
                access: command.canonical_access(),
            },
            Self::Backend { part, backend } => Key::Backend {
                part,
                program: backend,
            },
        };
        serde_json::to_string(&key).expect("a tree of strings always serializes")
    }
}

impl TabManifest {
    /// Everything this manifest asks for, [`AccessItem::Run`] first.
    /// `backend_digest` as in [`Self::permissions_hash_with_backend_digest`].
    pub fn access_items<'a>(&'a self, backend_digest: Option<&'a str>) -> Vec<AccessItem<'a>> {
        let runs_in = match self.page() {
            Some(_) => CommandPlace::Page,
            None => CommandPlace::Conversation,
        };
        let backend = self
            .canonical_backend(backend_digest)
            .map(|backend| AccessItem::Backend {
                part: &self.id,
                backend,
            });
        std::iter::once(AccessItem::Run)
            .chain(
                self.permissions
                    .iter()
                    .map(|scope| AccessItem::Permission(scope)),
            )
            .chain(
                self.allowed_origins()
                    .iter()
                    .map(|origin| AccessItem::Origin(origin)),
            )
            .chain(self.origin_fields().map(AccessItem::UserOrigin))
            .chain(self.secret_fields().flat_map(|field| {
                self.secret_destinations(field)
                    .into_iter()
                    .map(move |to| AccessItem::Secret {
                        part: &self.id,
                        field,
                        to,
                    })
            }))
            .chain(
                self.commands
                    .iter()
                    .map(|command| AccessItem::Command { command, runs_in }),
            )
            .chain(backend)
            .collect()
    }

    /// Where `secret` may be sent: its own `origin`, else every site this
    /// manifest may reach.
    fn secret_destinations<'a>(&'a self, secret: &'a TabConfigField) -> Vec<&'a str> {
        match &secret.origin {
            Some(origin) => vec![origin],
            None => {
                let declared = self.allowed_origins().iter().map(String::as_str);
                declared
                    .chain(self.origin_fields().map(|field| field.key.as_str()))
                    .collect()
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::tab::test_support::{manifest, manifest_json_for};

    fn keys(overrides: serde_json::Value, digest: Option<&str>) -> Vec<String> {
        let manifest = manifest(overrides);
        let items = manifest.access_items(digest);
        items.iter().map(AccessItem::key).collect()
    }

    /// The stored form: changing it asks every user of a plugin again.
    #[test]
    fn keys_are_the_documented_canonical_json() {
        assert_eq!(
            keys(
                json!({"permissions": [], "network": null, "configuration": []}),
                None
            ),
            [r#""run""#]
        );
        let all = keys(
            json!({
                "permissions": ["projects:read"],
                "network": {"allowed_origins": ["https://a.example"], "reasoning": "r"},
                "configuration": [
                    {"key": "site", "type": "origin", "label": "Site", "scope": "global"},
                    {"key": "token", "type": "secret", "label": "T", "scope": "global", "origin": "site"},
                    {"key": "other", "type": "secret", "label": "O", "scope": "global"},
                    {"key": "email", "type": "string", "label": "E", "scope": "global"}
                ],
                "commands": [
                    {"program": "git", "reasoning": "r"},
                    {"program": "aws", "reasoning": "r", "allowed_args": [["s3"], ["ec2"]]}
                ],
                "backend": {"protocol": 1, "binary": {"linux-x86_64": "bin/l"}, "reasoning": "r"}
            }),
            None,
        );
        let part = &manifest(json!({})).id;
        let secret = |key: &str, origin: &str| {
            format!(r#"{{"secret":{{"part":"{part}","key":"{key}","origin":"{origin}"}}}}"#)
        };
        assert_eq!(
            all,
            [
                r#""run""#.to_owned(),
                r#"{"permission":"projects:read"}"#.to_owned(),
                r#"{"origin":"https://a.example"}"#.to_owned(),
                r#"{"user_origin":"site"}"#.to_owned(),
                secret("token", "site"),
                secret("other", "https://a.example"),
                secret("other", "site"),
                r#"{"command":{"program":"git","runs_in":"conversation"}}"#.to_owned(),
                r#"{"command":{"program":"aws","runs_in":"conversation","access":{"allowed_args":[["ec2"],["s3"]]}}}"#
                    .to_owned(),
                format!(
                    r#"{{"backend":{{"part":"{part}","program":{{"protocol":1,"binary":{{"linux-x86_64":"bin/l"}}}}}}}}"#
                ),
            ]
        );
    }

    #[test]
    fn a_wider_command_and_another_binary_are_other_accesses() {
        let command = |command: serde_json::Value| keys(json!({"commands": [command]}), None);
        let any = command(json!({"program": "aws", "reasoning": "r"}));
        let some =
            command(json!({"program": "aws", "reasoning": "other", "allowed_args": [["s3"]]}));
        assert_ne!(any, some);
        // The reason shown for a program is not part of what it may do.
        assert_eq!(
            any,
            command(json!({"program": "aws", "reasoning": "other"}))
        );

        let backend = json!({"backend": {"protocol": 1, "reasoning": "r",
            "binary": {"darwin-aarch64": "bin/m", "darwin-x86_64": "bin/m", "linux-x86_64": "bin/l"}}});
        if crate::tab::TabPlatform::current().is_some() {
            assert_ne!(
                keys(backend.clone(), Some(&"a".repeat(64))),
                keys(backend, Some(&"b".repeat(64)))
            );
        }
    }

    /// Another part of the plugin may already reach the new site: sending the
    /// secret there still is something the user never accepted.
    #[test]
    fn a_secret_bound_to_no_site_is_asked_about_again_for_each_new_one() {
        let secrets = |origin: Option<&str>, sites: &[&str]| -> Vec<String> {
            let mut secret =
                json!({"key": "token", "type": "secret", "label": "T", "scope": "global"});
            if let Some(origin) = origin {
                secret["origin"] = origin.into();
            }
            let all = keys(
                json!({
                    "network": {"allowed_origins": sites, "reasoning": "r"},
                    "configuration": [secret],
                }),
                None,
            );
            all.into_iter()
                .filter(|key| key.contains("secret"))
                .collect()
        };
        let (one, two) = ("https://a.example", "https://b.example");
        let before = secrets(None, &[one]);
        let after = secrets(None, &[one, two]);
        assert_eq!((before.len(), after.len()), (1, 2));
        assert!(after.contains(&before[0]));
        // Bound to the site it already went to, it asks for nothing more.
        assert_eq!(secrets(Some(one), &[one, two]), before);
        assert_ne!(secrets(Some(two), &[one, two]), before);
    }

    /// Each part has its own stored value under the same field key.
    #[test]
    fn a_secret_allowed_for_one_part_is_not_for_another() {
        let secret = |part: &str| {
            let fields = json!({
                "network": {"allowed_origins": ["https://a.example"], "reasoning": "r"},
                "configuration": [
                    {"key": "token", "type": "secret", "label": "T", "scope": "global"}
                ],
            });
            let manifest: TabManifest =
                serde_json::from_value(manifest_json_for(part, fields)).unwrap();
            let items = manifest.access_items(None);
            let mut keys = items.iter().map(AccessItem::key);
            keys.find(|key| key.contains("secret")).unwrap()
        };
        assert_ne!(secret("one"), secret("two"));
    }

    #[test]
    fn a_program_allowed_for_a_page_is_not_allowed_in_the_users_folders() {
        let commands = json!([{"program": "git", "reasoning": "r"}]);
        let tab = keys(json!({"commands": commands}), None);
        let page = keys(
            json!({
                "schema_version": 2,
                "commands": commands,
                "contributes": {"page": {"label": "Tickets"}},
            }),
            None,
        );
        assert!(page.contains(&r#"{"command":{"program":"git","runs_in":"page"}}"#.to_owned()));
        assert_ne!(tab, page);
    }

    #[test]
    fn what_a_part_contributes_asks_for_nothing_by_itself() {
        let plain = keys(json!({"schema_version": 2}), None);
        let page = json!({"schema_version": 2, "contributes": {"page": {"label": "Tickets"}}});
        assert_eq!(keys(page, None), plain);
    }
}
