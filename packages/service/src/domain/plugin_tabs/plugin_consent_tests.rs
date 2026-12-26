//! What the user allows one part of a plugin holds for its other parts, built
//! here or installed: across the consent route, the switches and the summary.
use axum::extract::{Json, Path, Query, State};
use serde_json::{json, Value};

use super::managed::policy::tests::configure;
use super::managed::storage::{self, fixtures, Activation};
use super::models::{
    PluginTabConsentRequest, PluginTabNewAccess, PluginTabProjectQuery, PluginTabSummary,
};
use super::{
    consent, enablement, managed, registry, routes, summary, test_support, PluginTabChangedEvent,
};
use crate::domain::plugins::state::PluginsState;
use tokio::sync::broadcast::Receiver;

async fn state() -> PluginsState {
    PluginsState::quiet(test_support::pool().await)
}

async fn shown(state: &PluginsState, id: &str) -> PluginTabSummary {
    summary::get(&state.write_pool, id, None).await.unwrap()
}

/// Accept `hash` for `id` as the consent dialog does.
async fn accept(state: &PluginsState, id: &str, hash: Option<String>) -> PluginTabSummary {
    let body = PluginTabConsentRequest {
        permissions_hash: hash.unwrap(),
        trusts_code: true,
    };
    let query = PluginTabProjectQuery { project_id: None };
    let accepted = routes::plugin_tab_consent_handler(
        State(state.clone()),
        Path(id.into()),
        Query(query),
        Json(body),
    );
    accepted.await.unwrap().0
}

/// The tabs and pages announced as changed since the last call.
fn told(events: &mut Receiver<PluginTabChangedEvent>) -> Vec<String> {
    let mut told = Vec::new();
    while let Ok(event) = events.try_recv() {
        told.push(event.plugin_id);
    }
    told.sort();
    told
}

/// A part asking for `permissions` and nothing else.
fn asking(permissions: &[&str]) -> Value {
    json!({ "permissions": permissions, "network": null, "configuration": [] })
}

fn page(permissions: &[&str]) -> Value {
    let mut manifest = asking(permissions);
    manifest["schema_version"] = json!(2);
    manifest["tab"] = Value::Null;
    manifest["contributes"] = json!({ "page": { "label": "Projects" } });
    manifest
}

#[tokio::test]
async fn seeing_the_projects_is_allowed_to_every_part_at_once() {
    test_support::write_plugin(
        "suite",
        &[
            ("page", "suite-page", page(&["projects:read"])),
            ("tab", "suite-tab", asking(&["projects:read"])),
            ("tab", "suite-git", asking(&["projects:read", "git:read"])),
            ("page", "suite-quiet", page(&[])),
        ],
    );
    test_support::write_plugin("other", &[("tab", "other-tab", asking(&["projects:read"]))]);
    test_support::write_tab("alone", asking(&["projects:read"]));
    let state = state().await;
    for id in ["suite-page", "suite-tab", "suite-git", "suite-quiet"] {
        let part = shown(&state, id).await;
        assert!(
            part.enablement.consent_required,
            "{id}: nothing allowed yet"
        );
        assert_eq!(part.plugin_id.as_deref(), Some("suite"));
        assert_eq!(part.new_access, None, "{id}: all of it is new");
    }
    let mut events = state.tab_events_tx.subscribe();

    let hash = shown(&state, "suite-page").await.permissions_hash;
    accept(&state, "suite-page", hash).await;

    let tab = registry::get("suite-tab").await.unwrap();
    let on = enablement::set(&state.write_pool, &tab, None, Some(true)).await;
    on.expect("its plugin may already see the projects");
    assert!(shown(&state, "suite-tab").await.enablement.effective);
    // Allowed is not turned on: that stays the user's switch.
    let quiet = shown(&state, "suite-quiet").await;
    assert!(!quiet.enablement.consent_required && !quiet.enablement.effective);
    // Only what the plugin was not allowed is new.
    let git = shown(&state, "suite-git").await;
    assert!(git.enablement.consent_required);
    let expected = PluginTabNewAccess {
        permissions: vec!["git:read".into()],
        ..Default::default()
    };
    assert_eq!(git.new_access, Some(expected));
    for id in ["other-tab", "alone"] {
        assert!(shown(&state, id).await.enablement.consent_required, "{id}");
    }
    // The list answers like one tab does.
    let listed = summary::list(&state.write_pool, None, false).await.unwrap();
    for tab in listed {
        let one = shown(&state, &tab.id).await;
        assert_eq!(tab.new_access, one.new_access, "{}", tab.id);
        assert_eq!(
            tab.enablement.consent_required, one.enablement.consent_required,
            "{}",
            tab.id
        );
    }
    // An announced part reloads where it is open: only what changed is.
    assert_eq!(
        told(&mut events),
        ["suite-page", "suite-quiet", "suite-tab"],
        "suite-git still waits for the user"
    );
    accept(&state, "suite-git", git.permissions_hash).await;
    assert_eq!(told(&mut events), ["suite-git"]);
}

#[tokio::test]
async fn a_native_program_is_allowed_for_its_own_part_only() {
    let native = |part: &str| {
        let mut manifest = asking(&[]);
        let binary: Value = cadencr_plugin_core::tab::TabPlatform::ALL
            .into_iter()
            .map(|platform| (platform.to_string(), json!(format!("bin/{part}"))))
            .collect::<serde_json::Map<_, _>>()
            .into();
        manifest["backend"] = json!({ "protocol": 1, "reasoning": "r", "binary": binary });
        manifest["commands"] = json!([{ "program": "git", "reasoning": "r" }]);
        manifest
    };
    // The same relative path in two folders is two programs.
    test_support::write_plugin(
        "suite",
        &[
            ("tab", "suite-one", native("same")),
            ("tab", "suite-two", native("same")),
        ],
    );
    let state = state().await;
    let hash = shown(&state, "suite-one").await.permissions_hash;
    let accepted = accept(&state, "suite-one", hash).await;
    assert!(!accepted.enablement.consent_required);
    let two = shown(&state, "suite-two").await;
    assert!(two.enablement.consent_required);
    let expected = PluginTabNewAccess {
        backend: true,
        ..Default::default()
    };
    assert_eq!(two.new_access, Some(expected));
}

/// Install (or stage) version 1.0.`revision` of tab `id`, a part of plugin
/// `suite`, asking for `permissions`.
fn publish(temp: &std::path::Path, id: &str, revision: usize, permissions: &[&str]) {
    let (mut receipt, archive, files, _) = fixtures::fixture_for()
        .root(&temp.join(format!("{id}-{revision}")))
        .id(id)
        .revision(revision)
        .permissions(permissions)
        .call();
    receipt.index = fixtures::published_by("suite", &[&[&receipt.index]]);
    let activation = match revision {
        0 => Activation::Activate,
        _ => Activation::Stage,
    };
    storage::commit_revision()
        .root(&storage::root())
        .receipt(&receipt)
        .archive(&archive)
        .files(&files)
        .activation(activation)
        .call()
        .unwrap();
}

#[tokio::test]
async fn allowing_an_update_installs_what_the_other_parts_waited_with() {
    let _policy = configure(json!([
        {"tab_id":"blocked","version_requirement":"=1.0.1","reason":"the update is malware"}
    ]));
    let temp = tempfile::tempdir().unwrap();
    for id in ["first", "second", "third", "blocked"] {
        publish(temp.path(), id, 0, &["projects:read"]);
    }
    let state = state().await;
    let hash = shown(&state, "first").await.permissions_hash;
    let first = accept(&state, "first", hash).await;
    assert_eq!(first.plugin_id.as_deref(), Some("suite"));
    assert_eq!(first.bundle_id, None, "installed, not built here");
    assert!(!shown(&state, "second").await.enablement.consent_required);

    // Every part's update asks for more; the third for more still.
    publish(temp.path(), "first", 1, &["projects:read", "git:read"]);
    publish(temp.path(), "second", 1, &["git:read"]);
    publish(temp.path(), "third", 1, &["git:read", "files:read"]);
    publish(temp.path(), "blocked", 1, &["git:read"]);
    let mut events = state.tab_events_tx.subscribe();
    let update = shown(&state, "first").await.pending_update.unwrap();
    let accepted = accept(&state, "first", Some(update.permissions_hash)).await;
    assert_eq!(accepted.version.as_deref(), Some("1.0.1"));

    let second = shown(&state, "second").await;
    assert_eq!(second.version.as_deref(), Some("1.0.1"));
    assert!(second.pending_update.is_none() && !second.enablement.consent_required);
    let third = shown(&state, "third").await;
    assert_eq!(third.version.as_deref(), Some("1.0.0"));
    assert!(third.pending_update.is_some(), "it still asks for files");
    let blocked = shown(&state, "blocked").await;
    assert_eq!(blocked.version.as_deref(), Some("1.0.0"));
    assert!(blocked.pending_update.unwrap().blocked_reason.is_some());
    assert_eq!(told(&mut events), ["first", "second"]);
}

#[tokio::test]
async fn a_plugin_installed_again_shares_nothing_from_before() {
    let _policy = configure(json!([]));
    let temp = tempfile::tempdir().unwrap();
    for id in ["first", "second"] {
        publish(temp.path(), id, 0, &["projects:read"]);
    }
    let state = state().await;
    let hash = shown(&state, "first").await.permissions_hash;
    accept(&state, "first", hash).await;
    let remove = async |id: &str| {
        let removed = managed::routes::remove_managed_tab(State(state.clone()), Path(id.into()));
        assert!(removed.await.unwrap().0);
    };
    // What an install does before it reads what is allowed.
    let suite = consent::PluginKey::marketplace("suite");
    let install_again = async || {
        let started = managed::service::start_anew_if_absent(&state.write_pool, &suite);
        started.await.unwrap();
    };
    remove("first").await;
    install_again().await;
    let second = shown(&state, "second").await;
    assert!(
        !second.enablement.consent_required,
        "the plugin still has a part"
    );
    // The last part, which no longer says whose it is.
    let left = storage::directory(&storage::root(), "second").unwrap();
    let left = left.unwrap();
    fixtures::unseal_tree(&left);
    let manifest = std::fs::read(left.join("tab.json")).unwrap();
    std::fs::write(left.join("tab.json"), "{}").unwrap();
    install_again().await;
    std::fs::write(left.join("tab.json"), manifest).unwrap();
    remove("second").await;
    let again = tempfile::tempdir().unwrap();
    for id in ["first", "second"] {
        publish(again.path(), id, 0, &["projects:read"]);
    }
    let second = shown(&state, "second").await;
    assert!(second.enablement.consent_required);
    assert_eq!(second.new_access, None, "all of it is new");
    let first = shown(&state, "first").await;
    assert!(
        !first.enablement.consent_required,
        "what was accepted for this very part is kept, as for a tab on its own"
    );
}

#[tokio::test]
async fn a_plugin_built_here_says_nothing_about_an_installed_one() {
    let _policy = configure(json!([]));
    let temp = tempfile::tempdir().unwrap();
    publish(temp.path(), "installed", 0, &["projects:read"]);
    test_support::write_plugin("suite", &[("tab", "built", asking(&["projects:read"]))]);
    let state = state().await;
    let hash = shown(&state, "built").await.permissions_hash;
    accept(&state, "built", hash).await;
    let installed = shown(&state, "installed").await;
    assert_eq!(installed.plugin_id.as_deref(), Some("suite"));
    assert!(installed.enablement.consent_required);
}
