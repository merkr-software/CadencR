//! What a CLI's servers look like in one project, as kept on disk: their
//! registry icons, by the name their tools carry (see `mcp_server_icons`).

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use super::types::McpIcon;

/// A listing older than this is made again behind the answer it gives.
const REFRESH_AFTER: Duration = Duration::from_secs(24 * 60 * 60);
/// A CLI that failed, or a registry that did not answer, is asked again after
/// this: each attempt starts every server.
pub const RETRY_AFTER: Duration = Duration::from_secs(15 * 60);

/// By server name. `None`: the registry did not answer.
pub type Found = Vec<(String, Option<Vec<McpIcon>>)>;

/// The servers one CLI lists in one project, with their registry icons.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    /// `None`: the servers or the CLI's config changed since.
    pub listed_at: Option<DateTime<Utc>>,
    /// By [`server_key`]. A name the CLI does not list has no icon, or the last
    /// ones it had: a transcript goes on showing the calls of a server since
    /// removed.
    icons: BTreeMap<String, Vec<McpIcon>>,
    /// The ones listed that the registry did not answer about.
    unanswered: BTreeSet<String>,
}

/// What an answer still needs from a new listing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Need {
    Nothing,
    /// It stands, but is old.
    Refresh,
    /// It is not known yet, or may be wrong.
    Listing,
}

impl Listing {
    /// `found`, over what `previous` knew. `asked` are the names looked up:
    /// those the CLI does not list are not looked for again before a refresh.
    pub fn new(found: Found, asked: &BTreeSet<String>, previous: Option<Listing>) -> Self {
        let mut listed: BTreeMap<String, Option<Vec<McpIcon>>> = BTreeMap::new();
        for (name, icons) in found {
            listed
                .entry(server_key(&name))
                // Two servers read the same in a tool's name: neither is shown.
                .and_modify(|icons| *icons = Some(Vec::new()))
                .or_insert(icons);
        }
        let mut icons = previous.map(|listing| listing.icons).unwrap_or_default();
        let mut unanswered = BTreeSet::new();
        for (key, found) in listed {
            match found {
                Some(found) => {
                    icons.insert(key, found);
                }
                // The icons it had still show meanwhile.
                None => {
                    unanswered.insert(key);
                }
            }
        }
        for name in asked.difference(&unanswered) {
            icons.entry(name.clone()).or_default();
        }
        Self {
            listed_at: Some(Utc::now()),
            icons,
            unanswered,
        }
    }

    pub fn lookup(&self, key: &str, now: DateTime<Utc>) -> (Vec<McpIcon>, Need) {
        // A date in the future (the clock moved) counts as old.
        let age = self
            .listed_at
            .and_then(|listed_at| (now - listed_at).to_std().ok());
        let within = |limit| age.is_some_and(|age| age < limit);
        let known = self.icons.get(key);
        let need = if self.listed_at.is_none() {
            Need::Listing
        } else if self.unanswered.contains(key) {
            if within(RETRY_AFTER) {
                Need::Nothing
            } else {
                Need::Listing
            }
        } else if known.is_none() {
            Need::Listing
        } else if within(REFRESH_AFTER) {
            Need::Nothing
        } else {
            Need::Refresh
        };
        (known.cloned().unwrap_or_default(), need)
    }
}

/// One key for a server's configured name and for the name its tools carry:
/// agent CLIs spell `claude.ai Linear` as `mcp__claude_ai_Linear__…`.
pub fn server_key(name: &str) -> String {
    let mut key = String::with_capacity(name.len());
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' {
            key.push(ch);
        } else if !key.ends_with('_') {
            key.push('_');
        }
    }
    key.trim_matches('_').to_string()
}

/// The listing kept in `file`. One that cannot be read is made again.
pub async fn read(file: &Path) -> Option<Listing> {
    let bytes = match tokio::fs::read(file).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            tracing::warn!(file = %file.display(), %error, "cannot read the cached MCP server icons");
            return None;
        }
    };
    serde_json::from_slice(&bytes)
        .inspect_err(|error| {
            tracing::warn!(file = %file.display(), %error, "discarding unreadable cached MCP server icons");
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn icons(name: &str) -> Option<Vec<McpIcon>> {
        Some(vec![McpIcon {
            src: format!("https://acme.com/{name}.svg"),
            theme: None,
        }])
    }

    fn found(servers: &[(&str, Option<Vec<McpIcon>>)]) -> Found {
        servers
            .iter()
            .map(|(name, icons)| (name.to_string(), icons.clone()))
            .collect()
    }

    fn listing(servers: &[(&str, Option<Vec<McpIcon>>)], previous: Option<Listing>) -> Listing {
        Listing::new(found(servers), &BTreeSet::new(), previous)
    }

    #[test]
    fn a_tool_name_finds_its_server_and_never_a_near_one() {
        let listing = listing(
            &[
                ("claude.ai Linear", icons("linear")),
                ("acme.docs", icons("docs")),
                ("acme docs", icons("other")),
            ],
            None,
        );
        let lookup = |name: &str| listing.lookup(&server_key(name), Utc::now());
        let linear = (icons("linear").unwrap(), Need::Nothing);
        assert_eq!(lookup("claude_ai_Linear"), linear);
        assert_eq!(lookup("claude.ai Linear"), linear);
        assert_eq!(
            lookup("acme_docs"),
            (vec![], Need::Nothing),
            "two servers read the same"
        );
        assert_eq!(lookup("Linear"), (vec![], Need::Listing));
    }

    #[test]
    fn a_known_server_never_waits_and_an_unknown_one_is_listed() {
        let mut listing = listing(&[("acme", icons("acme")), ("unasked", None)], None);
        let now = listing.listed_at.unwrap();
        let day = REFRESH_AFTER;
        let acme = |need| (icons("acme").unwrap(), need);
        assert_eq!(listing.lookup("acme", now + day / 2), acme(Need::Nothing));
        assert_eq!(listing.lookup("acme", now + day * 400), acme(Need::Refresh));
        assert_eq!(
            listing.lookup("acme", now - day),
            acme(Need::Refresh),
            "the clock moved back"
        );
        assert_eq!(listing.lookup("unasked", now), (vec![], Need::Nothing));
        assert_eq!(
            listing.lookup("unasked", now + RETRY_AFTER),
            (vec![], Need::Listing)
        );
        assert_eq!(listing.lookup("added", now), (vec![], Need::Listing));

        listing.listed_at = None;
        assert_eq!(listing.lookup("acme", now), acme(Need::Listing));
    }

    #[test]
    fn a_new_listing_corrects_the_previous_one_without_losing_a_logo() {
        let previous = listing(
            &[
                ("moved", icons("old")),
                ("offline", icons("offline")),
                ("removed", icons("removed")),
            ],
            None,
        );
        let asked = BTreeSet::from(["gone".to_string()]);
        let found = found(&[("moved", icons("new")), ("offline", None), ("fresh", None)]);
        let next = Listing::new(found, &asked, Some(previous));
        let now = next.listed_at.unwrap();
        let known = |name: &str| (icons(name).unwrap(), Need::Nothing);
        assert_eq!(next.lookup("moved", now), known("new"));
        assert_eq!(next.lookup("removed", now), known("removed"));
        assert_eq!(next.lookup("gone", now), (vec![], Need::Nothing));
        assert_eq!(next.lookup("fresh", now), (vec![], Need::Nothing));
        assert_eq!(next.lookup("offline", now), known("offline"));
        assert_eq!(
            next.lookup("offline", now + RETRY_AFTER),
            (icons("offline").unwrap(), Need::Listing),
            "kept, not confirmed"
        );

        let asked = BTreeSet::from(["fresh".to_string()]);
        let last = Listing::new(Found::new(), &asked, Some(next));
        assert_eq!(
            last.lookup("fresh", now + RETRY_AFTER * 2),
            (vec![], Need::Nothing),
            "removed while unanswered"
        );
    }

    #[tokio::test]
    async fn an_unreadable_copy_counts_as_none() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("listing.json");
        assert_eq!(read(&file).await, None);
        std::fs::write(&file, b"{").unwrap();
        assert_eq!(read(&file).await, None);
        let kept = listing(&[("acme", icons("acme"))], None);
        std::fs::write(&file, serde_json::to_vec(&kept).unwrap()).unwrap();
        assert_eq!(read(&file).await, Some(kept));
    }
}
