//! A page's commands through the real router (§11.5): only what it declares,
//! in its own folder, and processes that end with the page's permission.
use super::realtime::{connect, next, reply, send};
use super::*;
use cadencr_service::domain::restart_continuations::recover_at_startup;

const PAGE: &str = "console";
const SELF: &str = "/api/plugin-tabs/self/processes";
const SEEN_BY_USER: &str = "/api/plugin-tabs/console/processes";

pub(super) fn write(tabs: &Path) {
    write_tab(
        tabs,
        PAGE,
        json!({
            "schema_version": 2,
            "contributes": { "page": { "label": "Console" } },
            "permissions": [],
            "commands": [
                {"program": "git", "allowed_args": [["init"], ["rev-parse", "--show-toplevel"]],
                 "reasoning": "Reads its own folder."},
                {"program": "tail", "allowed_args": [["-f"]], "long_running": true,
                 "reasoning": "Stands in for a tunnel."},
            ],
        }),
    );
}

async fn enable_everywhere(fixture: &Fixture, enabled: bool) {
    let reply = fixture
        .send(
            Method::PUT,
            &format!("/api/plugin-tabs/{PAGE}/enablement"),
            None,
            Some(json!({ "project_id": null, "enabled": enabled })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.json());
}

async fn page_token(fixture: &Fixture) -> String {
    let path = format!("/api/plugin-tabs/{PAGE}/page-grant");
    let reply = fixture.send(Method::POST, &path, None, None).await;
    assert_eq!(reply.status, StatusCode::OK, "{}", reply.json());
    reply.json()["token"].as_str().unwrap().to_string()
}

async fn post(fixture: &Fixture, token: &str, path: &str, program: &str, args: Value) -> Reply {
    let body = json!({ "program": program, "args": args });
    fixture
        .send(Method::POST, path, Some(token), Some(body))
        .await
}

async fn start(fixture: &Fixture, token: &str) -> String {
    let started = post(fixture, token, SELF, "tail", json!(["-f", "/dev/null"])).await;
    assert_eq!(started.status, StatusCode::OK, "{}", started.json());
    let process = started.json();
    assert_eq!(process["state"], "running", "{process}");
    process["id"].as_str().unwrap().to_string()
}

pub(super) async fn verify(fixture: &Fixture) {
    let tab = fixture.token("runner").await;
    fixture.consent(PAGE).await;
    enable_everywhere(fixture, true).await;
    let token = page_token(fixture).await;
    short_commands(fixture, &token).await;
    refusals(fixture, &token, &tab).await;
    stops(fixture, &token).await;
    survives_a_killed_service_until_the_next_start(fixture, &token).await;
    outlives_the_token_but_not_the_permission(fixture, &token).await;
}

async fn recorded(fixture: &Fixture) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM agent_process_ledger WHERE session_id = 0")
        .fetch_one(&fixture.pool)
        .await
        .unwrap()
}

async fn eventually_recorded(fixture: &Fixture, expected: i64) {
    for _ in 0..100 {
        if recorded(fixture).await == expected {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("expected {expected} recorded processes");
}

/// A running process is on record, so a service that was killed finds it at its
/// next start; one that ended is not.
async fn survives_a_killed_service_until_the_next_start(fixture: &Fixture, token: &str) {
    recover_at_startup(&fixture.pool, None, false)
        .await
        .unwrap();
    let stopped = start(fixture, token).await;
    eventually_recorded(fixture, 1).await;
    let own = format!("{SELF}/{stopped}");
    fixture.send(Method::DELETE, &own, Some(token), None).await;
    eventually_recorded(fixture, 0).await;

    start(fixture, token).await;
    eventually_recorded(fixture, 1).await;
    recover_at_startup(&fixture.pool, None, false)
        .await
        .unwrap();
    let ended = first_ended(fixture).await;
    // Nobody asked for it here: to this service, it ended by itself.
    assert_eq!(ended["end_reason"], "exited", "{ended}");
}

/// The newest process, once it has ended.
async fn first_ended(fixture: &Fixture) -> Value {
    for _ in 0..100 {
        let list = fixture
            .send(Method::GET, SEEN_BY_USER, None, None)
            .await
            .json();
        if list[0]["state"] == "exited" {
            return list[0].clone();
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the process is still running");
}

async fn short_commands(fixture: &Fixture, token: &str) {
    let exec = "/api/plugin-tabs/self/exec";
    let init = post(fixture, token, exec, "git", json!(["init"])).await;
    assert_eq!(init.json()["success"], true, "{}", init.json());
    let ran = post(
        fixture,
        token,
        exec,
        "git",
        json!(["rev-parse", "--show-toplevel"]),
    )
    .await;
    let top = std::path::PathBuf::from(ran.json()["stdout"].as_str().unwrap().trim());
    assert!(top.ends_with(format!("tab-state/{PAGE}")), "{top:?}");

    let refused = post(fixture, token, exec, "git", json!(["rev-parse", "HEAD"])).await;
    assert_eq!(
        (refused.status, refused.code().as_str()),
        (StatusCode::FORBIDDEN, "PLUGIN_EXEC_DENIED")
    );
    let activity = fixture
        .send(
            Method::GET,
            &format!("/api/plugin-tabs/{PAGE}/activity"),
            None,
            None,
        )
        .await
        .json();
    let outcomes: Vec<&str> = activity["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|record| record["outcome"].as_str().unwrap())
        .collect();
    assert_eq!(outcomes, ["refused", "exited", "exited"]);
}

async fn refusals(fixture: &Fixture, token: &str, tab: &str) {
    for (program, args) in [
        ("git", json!(["init"])),
        ("tail", json!(["/dev/null"])),
        ("ls", json!([])),
    ] {
        let refused = post(fixture, token, SELF, program, args).await;
        assert_eq!(refused.code(), "PLUGIN_EXEC_DENIED", "{program}");
    }
    let from_a_tab = post(fixture, tab, SELF, "git", json!([])).await;
    assert_eq!(from_a_tab.code(), "PLUGIN_BINDING_DENIED");
    let from_the_app = fixture
        .send(
            Method::POST,
            SELF,
            None,
            Some(json!({"program": "tail", "args": ["-f"]})),
        )
        .await;
    assert_eq!(from_the_app.code(), "PLUGIN_TOKEN_REQUIRED");
    let user_list = fixture
        .send(Method::GET, SEEN_BY_USER, Some(token), None)
        .await;
    assert_eq!(user_list.code(), "PLUGIN_SCOPE_DENIED");
}

async fn stops(fixture: &Fixture, token: &str) {
    let mut ws = connect(fixture, token).await;
    send(
        &mut ws,
        "watch",
        "subscribe",
        json!({"topic": "exec.processes"}),
    )
    .await;
    assert_eq!(reply(&mut ws, "watch").await["action"], "subscribed");
    // Told to read once up front, then after each change.
    assert_eq!(next(&mut ws).await["action"], "event");
    let by_page = start(fixture, token).await;
    let told = next(&mut ws).await;
    assert_eq!(
        told["payload"]["envelope"]["action"], "processes.changed",
        "{told}"
    );
    let by_user = start(fixture, token).await;

    let own = format!("{SELF}/{by_page}");
    let stopped = fixture.send(Method::DELETE, &own, Some(token), None).await;
    assert_eq!(stopped.status, StatusCode::NO_CONTENT);
    let users = format!("{SEEN_BY_USER}/{by_user}");
    let stopped = fixture.send(Method::DELETE, &users, None, None).await;
    assert_eq!(stopped.status, StatusCode::NO_CONTENT);
    let list = fixture
        .send(Method::GET, SELF, Some(token), None)
        .await
        .json();
    let ends: Vec<&str> = list
        .as_array()
        .unwrap()
        .iter()
        .map(|process| process["end_reason"].as_str().unwrap())
        .collect();
    assert_eq!(ends, ["stopped_by_user", "stopped_by_page"]);
    let unknown = format!("{SELF}/nope");
    let missing = fixture
        .send(Method::DELETE, &unknown, Some(token), None)
        .await;
    assert_eq!(missing.code(), "PLUGIN_PROCESS_NOT_FOUND");
}

async fn outlives_the_token_but_not_the_permission(fixture: &Fixture, token: &str) {
    let id = start(fixture, token).await;
    // A reload of the page: another token, the same process.
    let reloaded = page_token(fixture).await;
    let list = fixture
        .send(Method::GET, SELF, Some(&reloaded), None)
        .await
        .json();
    assert_eq!(
        (&list[0]["id"], &list[0]["state"]),
        (&json!(id), &json!("running"))
    );

    enable_everywhere(fixture, false).await;
    assert_eq!(first_ended(fixture).await["end_reason"], "revoked");
}
