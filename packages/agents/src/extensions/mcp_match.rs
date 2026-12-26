//! Which registry server an installed one runs, and whether the registry has
//! a newer version of the package it pins.

use futures::StreamExt;

use super::installed_package::{may_hold_spaces, package_in_launch};
use super::mcp_registry::RegistryEntry;
use super::service::{Cached, ExtensionsService, MATCH_TTL};
use super::types::{CliMcpServer, McpIcon, McpInstallOption, McpInstallation, McpPackageRef};
use super::ExtensionError;
use crate::updates::version::is_newer;

/// Registry lookups in flight at once while building an inventory.
const MATCH_CONCURRENCY: usize = 6;
/// Entries read per search, the registry's own maximum: a shared host's
/// namespace (`app.vercel`) holds many publishers.
const CANDIDATES: u32 = 100;

pub fn package_of(server: &CliMcpServer) -> Option<(usize, McpPackageRef)> {
    package_in_launch(server.command.as_deref()?, &server.args)
}

/// Whether `option` launches `package`.
fn option_runs(option: &McpInstallOption, package: &McpPackageRef) -> bool {
    option.kind == package.registry_type
        && option.identifier.as_deref() == Some(package.identifier.as_str())
}

/// The registry's newer version of the package `package` pins, if any.
pub fn newer_version(entry: &RegistryEntry, package: &McpPackageRef) -> Option<String> {
    let current = package.version.as_deref()?;
    entry
        .server
        .options
        .iter()
        .filter(|option| option_runs(option, package))
        .filter_map(|option| option.version.clone())
        .find(|latest| is_newer(latest, current))
}

/// Why Cadencr cannot re-add `server` exactly as it is, and so cannot update
/// it: `label`'s `add` has no flag for one of its settings, or its arguments
/// were read back joined by spaces and one may have held a space.
pub fn update_blocker(server: &CliMcpServer, package_index: usize, label: &str) -> Option<String> {
    if !server.unsupported_settings.is_empty() {
        return Some(format!(
            "{} has settings {label} cannot re-add from its command line ({}); update it in its config.",
            server.name,
            server.unsupported_settings.join(", ")
        ));
    }
    (server.args_space_joined && may_hold_spaces(&server.args, package_index)).then(|| {
        format!(
            "{label} prints {}'s arguments on one line, so one containing a space cannot be told apart; update it in its config.",
            server.name
        )
    })
}

fn same_url(a: &str, b: &str) -> bool {
    a.trim_end_matches('/')
        .eq_ignore_ascii_case(b.trim_end_matches('/'))
}

/// A server one CLI lists: its provider id, the CLI's label, the server.
pub type ListedServer = (String, String, CliMcpServer);

/// Every server matched to the registry, a few lookups at a time, in order.
pub async fn installations(
    service: &ExtensionsService,
    servers: Vec<ListedServer>,
) -> Vec<(McpInstallation, Option<RegistryEntry>)> {
    futures::stream::iter(servers)
        .map(|(provider_id, label, server)| installation(service, provider_id, label, server))
        .buffered(MATCH_CONCURRENCY)
        .collect()
        .await
}

/// The icons of the registry entry each of `servers` runs, by server name:
/// empty without an entry or an icon, `None` when the registry did not answer.
pub async fn icons(
    service: &ExtensionsService,
    servers: Vec<CliMcpServer>,
) -> Vec<(String, Option<Vec<McpIcon>>)> {
    futures::stream::iter(servers)
        .map(|server| async move {
            let package = package_of(&server).map(|(_, package)| package);
            let icons = registry_match(service, &server, package.as_ref())
                .await
                .ok()
                .map(|entry| entry.map(|entry| entry.server.icons).unwrap_or_default());
            (server.name, icons)
        })
        .buffered(MATCH_CONCURRENCY)
        .collect()
        .await
}

async fn installation(
    service: &ExtensionsService,
    provider_id: String,
    label: String,
    server: CliMcpServer,
) -> (McpInstallation, Option<RegistryEntry>) {
    let located = package_of(&server);
    let package = located.as_ref().map(|(_, package)| package.clone());
    // Unreachable (already logged) reads as unlisted here; the next inventory asks again.
    let matched = registry_match(service, &server, package.as_ref())
        .await
        .unwrap_or_default();
    let icons = matched
        .as_ref()
        .map(|entry| entry.server.icons.clone())
        .unwrap_or_default();
    // A connector or a plugin's server wears its entry's icon, but Cadencr
    // cannot change it: it stays out of that entry's listing.
    let entry = matched.filter(|_| server.managed_by.is_none());
    let update = match (&package, &entry) {
        (Some(package), Some(entry)) => newer_version(entry, package),
        _ => None,
    };
    let update_blocked = match (&update, &located) {
        (Some(_), Some((index, _))) => update_blocker(&server, *index, &label),
        _ => None,
    };
    (
        McpInstallation {
            provider_id,
            server,
            package,
            icons,
            update,
            update_blocked,
        },
        entry,
    )
}

/// What to search the registry for, which only looks inside entry names. A
/// remote starts with the reversed domain of its publisher (`mcp.acme.com` →
/// `com.acme`): the registry proves who owns that namespace, so the publisher's
/// own entry wins over someone else's for the same address. Then the installed
/// name, then the package's or the domain's own (`io.github.acme/mcp`). An
/// address without a public domain cannot be listed: it is not searched.
fn search_terms(server: &CliMcpServer, package: Option<&McpPackageRef>) -> Vec<String> {
    let mut terms = Vec::new();
    let own_name = match package {
        Some(package) => package.identifier.rsplit('/').next().map(str::to_string),
        None => {
            let Some((top, name)) = server.url.as_deref().and_then(publisher_domain) else {
                return terms;
            };
            terms.push(format!("{top}.{name}"));
            Some(name)
        }
    };
    // `claude.ai Acme`, `plugin:acme:acme`: no entry name holds these.
    if !server.name.contains([' ', ':']) {
        terms.push(server.name.clone());
    }
    if let Some(own_name) = own_name.filter(|name| !terms.contains(name)) {
        terms.push(own_name);
    }
    terms
}

/// `https://mcp.acme.com/mcp` → `("com", "acme")`.
fn publisher_domain(url: &str) -> Option<(String, String)> {
    let url = reqwest::Url::parse(url).ok()?;
    let mut labels = url.domain()?.rsplit('.');
    Some((labels.next()?.to_string(), labels.next()?.to_string()))
}

/// The registry server an installed one runs: same package, or same remote
/// URL. [`search_terms`] only finds candidates: a name proves nothing.
/// `Ok(None)`: not listed; `Err`: a search failed, so nobody knows.
pub async fn registry_match(
    service: &ExtensionsService,
    server: &CliMcpServer,
    package: Option<&McpPackageRef>,
) -> Result<Option<RegistryEntry>, ExtensionError> {
    let identity = match (package, &server.url) {
        (Some(package), _) => format!("{}:{}", package.registry_type, package.identifier),
        (None, Some(url)) => format!("url:{}", url.trim_end_matches('/')),
        (None, None) => return Ok(None),
    };
    if let Some(entry) = service
        .matches
        .lock()
        .await
        .get(&identity)
        .and_then(Cached::fresh)
    {
        return Ok(entry);
    }
    let queries = search_terms(server, package);
    let mut found = None;
    for query in queries {
        // Search results are already the latest versions, launch templates included.
        // One that failed ends it: a later, weaker term could only bring someone
        // else's entry for the same address.
        let (entries, _) = service
            .registry
            .search_entries(&query, None, CANDIDATES)
            .await
            .inspect_err(|error| tracing::warn!(query, %error, "MCP registry search failed"))?;
        found = entries.into_iter().find(|entry| {
            entry.server.options.iter().any(|option| match package {
                Some(package) => option_runs(option, package),
                None => option
                    .url
                    .as_deref()
                    .zip(server.url.as_deref())
                    .is_some_and(|(a, b)| same_url(a, b)),
            })
        });
        if found.is_some() {
            break;
        }
    }
    service
        .matches
        .lock()
        .await
        .insert(identity, Cached::new(found.clone(), MATCH_TTL));
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::McpTransport;

    fn server(args: &[&str]) -> CliMcpServer {
        CliMcpServer {
            name: "fs".into(),
            transport: McpTransport::Stdio,
            command: Some("npx".into()),
            args: args.iter().map(|arg| arg.to_string()).collect(),
            url: None,
            enabled: true,
            status: None,
            managed_by: None,
            args_space_joined: false,
            unsupported_settings: Vec::new(),
        }
    }

    #[test]
    fn a_remote_is_searched_by_its_publisher_whatever_its_name() {
        let mut remote = server(&[]);
        remote.url = Some("https://mcp.linear.app/mcp".into());
        assert_eq!(search_terms(&remote, None), ["app.linear", "fs", "linear"]);
        remote.name = "claude.ai Linear".into();
        assert_eq!(search_terms(&remote, None), ["app.linear", "linear"]);
        remote.name = "internal".into();
        remote.url = Some("http://127.0.0.1:3000/mcp".into());
        assert!(search_terms(&remote, None).is_empty());
    }

    #[test]
    fn a_package_is_searched_by_its_own_name() {
        let package = McpPackageRef {
            registry_type: "npm".into(),
            identifier: "@acme/fs".into(),
            version: None,
        };
        assert_eq!(search_terms(&server(&[]), Some(&package)), ["fs"]);
        let mut plugin = server(&[]);
        plugin.name = "plugin:acme:files".into();
        assert_eq!(search_terms(&plugin, Some(&package)), ["fs"]);
    }

    #[test]
    fn a_server_the_cli_can_re_add_is_not_blocked() {
        let plain = server(&["-y", "fs@1.0.0", "/My Path"]);
        assert_eq!(update_blocker(&plain, 1, "Codex"), None);
    }

    #[test]
    fn settings_add_cannot_set_block_the_update() {
        let mut extra = server(&["-y", "fs@1.0.0"]);
        extra.unsupported_settings = vec!["cwd".into()];
        assert!(update_blocker(&extra, 1, "Codex").is_some_and(|reason| reason.contains("(cwd)")));
    }

    #[test]
    fn joined_arguments_block_only_when_a_space_may_hide() {
        let mut spaced = server(&["-y", "fs@1.0.0", "/My", "Path"]);
        spaced.args_space_joined = true;
        assert!(update_blocker(&spaced, 1, "Claude Code").is_some());
        let mut single = server(&["-y", "fs@1.0.0", "/tmp"]);
        single.args_space_joined = true;
        assert_eq!(update_blocker(&single, 1, "Claude Code"), None);
    }
}
