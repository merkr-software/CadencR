use std::path::{Path, PathBuf};

use cadencr_plugin_core::tab::test_support::manifest_json_for;
use cadencr_plugin_core::tab::TabManifest;
use serde_json::{json, Value};
use sqlx::SqlitePool;

use super::paths;
use crate::domain::plugin_bundles::members;
use crate::error::AppError;
pub(crate) use crate::shared::test_db::migrated_pool as pool;

/// The stable code of a coded error; any other error fails the test.
pub(crate) fn error_code(error: &AppError) -> &'static str {
    match error.coded_error_or("") {
        "" => panic!("expected a coded error, got {error:?}"),
        code => code,
    }
}

/// Whether `pid` still runs. A zombie does not: a killed child whose parent
/// died too waits for init to reap it, and `kill -0` still finds it meanwhile.
#[cfg(unix)]
pub(crate) fn is_alive(pid: impl std::fmt::Display) -> bool {
    std::process::Command::new("ps")
        .args(["-o", "stat=", "-p", &pid.to_string()])
        .output()
        .is_ok_and(|output| {
            let state = String::from_utf8_lossy(&output.stdout);
            output.status.success() && !state.trim().is_empty() && !state.trim().starts_with('Z')
        })
}

/// Write `<tabs>/<id>/tab.json` (and an icon) in this test's isolated plugins dir.
pub(crate) fn write_tab(id: &str, overrides: Value) -> PathBuf {
    let dir = paths::tabs_dir().join(id);
    write_tab_files(&dir, id, overrides);
    dir
}

fn write_tab_files(dir: &Path, id: &str, overrides: Value) {
    std::fs::create_dir_all(dir).expect("tab dir");
    std::fs::write(
        dir.join("tab.json"),
        serde_json::to_vec_pretty(&manifest_json_for(id, overrides)).expect("json"),
    )
    .expect("write tab.json");
    std::fs::write(dir.join("icon.svg"), "<svg viewBox=\"0 0 24 24\"></svg>").expect("icon");
}

/// Write plugin `id` as built on this machine: `parts` are the kind (`tab`,
/// `page`), id and manifest overrides of each.
pub(crate) fn write_plugin(id: &str, parts: &[(&str, &str, Value)]) -> PathBuf {
    let folders: Vec<_> = parts.iter().map(|(kind, part, _)| (*kind, *part)).collect();
    let dir = members::tests::write_bundle(&members::bundles_dir(), id, &folders);
    for (_, part, overrides) in parts {
        write_tab_files(&dir.join(part), part, overrides.clone());
    }
    dir
}

pub(crate) async fn insert_project(pool: &SqlitePool, name: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO projects (name, path) VALUES (?, ?) RETURNING id")
        .bind(name)
        .bind(format!("/tmp/{name}"))
        .fetch_one(pool)
        .await
        .expect("project")
}

pub(crate) async fn insert_conversation(pool: &SqlitePool, project_id: i64) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO features (project_id, title, status) VALUES (?, 'f', 'active') RETURNING id",
    )
    .bind(project_id)
    .fetch_one(pool)
    .await
    .expect("conversation")
}

/// A page's manifest: a site the user names, and a login for that site only.
pub(crate) fn page_manifest(id: &str) -> TabManifest {
    serde_json::from_value(page_json(id)).expect("page manifest")
}

pub(crate) fn page_json(id: &str) -> Value {
    json!({
        "schema_version": 2,
        "kind": "tab",
        "id": id,
        "name": "Tickets",
        "version": "1.0.0",
        "api_version": 1,
        "entry": "dist/index.html",
        "contributes": { "page": { "label": "Tickets" } },
        "permissions": ["projects:read", "issues:read", "conversations:prepare"],
        "network": { "allowed_origins": [], "reasoning": "Reads the tickets of your site." },
        "configuration": [
            { "key": "site", "label": "Site", "type": "origin", "scope": "global" },
            { "key": "email", "label": "Email", "type": "string", "scope": "global" },
            { "key": "token", "label": "API token", "type": "secret", "scope": "global", "origin": "site" }
        ]
    })
}

/// Write [`page_json`] as an installed local page.
pub(crate) fn write_page(id: &str) -> PathBuf {
    let dir = paths::tabs_dir().join(id);
    std::fs::create_dir_all(&dir).expect("page dir");
    std::fs::write(dir.join("tab.json"), page_json(id).to_string()).expect("write tab.json");
    dir
}
