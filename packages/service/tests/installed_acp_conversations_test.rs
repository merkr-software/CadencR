//! End-to-end proof of conversation import from installed providers
//! (`docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md#conversations-command`): support
//! as `GET /api/imports/providers` reports it, then the list and a transcript
//! through the registry's adapter, for a package with the command, one with
//! only ACP `session/list` + `session/load`, one with neither, and one whose
//! agent does not start.
//!
//! Own test binary: `settings_store::init` is first-call-wins and
//! `provider_registry()` scans the providers directory once per process.

mod common;

use std::path::Path;

use cadencr_service::domain::agents::adapter::SavedTranscript;
use cadencr_service::domain::agents::providers::provider_registry;
use common::{start_migrated_test_server, TestServer};
use serde_json::{json, Value};

const COMMAND_ID: &str = "fake-history-command";
const ACP_ID: &str = "fake-history-acp";
const NEITHER_ID: &str = "fake-history-neither";
const BROKEN_ID: &str = "fake-history-broken";

fn write_descriptor(dir: &Path, id: &str, workspace: &Path, flag: Option<&str>) {
    let agent = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/fake_acp_history_agent.py")
        .canonicalize()
        .expect("fake ACP history agent fixture should exist");
    let log = workspace.join(format!("{id}.log"));
    let mut args = vec![json!("--workspace"), json!(workspace)];
    args.extend([json!("--log"), json!(log)]);
    args.extend(flag.map(|flag| json!(flag)));
    let descriptor = json!({
        "schema_version": 1,
        "agent": {
            "id": id,
            "name": id,
            "version": "1.0.0",
            "description": "Deterministic ACP v1 agent used in tests",
        },
        "installation": { "executable": { "command": agent, "args": args } },
    });
    std::fs::write(dir.join(format!("{id}.json")), descriptor.to_string())
        .expect("descriptor should be writable");
}

async fn support(server: &TestServer, provider: &str) -> Value {
    let url = format!("{}/api/imports/providers", server.base_url);
    let response = server.client.get(url).send().await.expect("request");
    assert_eq!(response.status(), 200);
    let body: Value = response.json().await.expect("JSON");
    let providers = body["providers"].as_array().expect("providers");
    let found = providers.iter().find(|it| it["provider"] == provider);
    found
        .unwrap_or_else(|| panic!("{provider}: {body}"))
        .clone()
}

async fn read(provider: &str, workspace: &Path, session_id: &str) -> Option<SavedTranscript> {
    let adapter = provider_registry().adapter(provider).expect("installed");
    let history = adapter.conversation_history().expect("history source");
    history
        .read_conversation(None, workspace, session_id)
        .await
        .expect("read")
}

fn kinds(transcript: &SavedTranscript) -> Vec<&str> {
    let messages = transcript.messages.iter();
    messages.map(|it| it.message_type.as_str()).collect()
}

#[tokio::test]
async fn installed_providers_offer_their_saved_conversations() {
    let settings = tempfile::tempdir().unwrap();
    cadencr_service::domain::settings_store::init(settings.path().to_path_buf());
    let providers = settings.path().join("providers");
    std::fs::create_dir_all(&providers).unwrap();
    let workspace = tempfile::tempdir().unwrap();
    let workspace = workspace.path().canonicalize().unwrap();
    for (id, flag) in [
        (COMMAND_ID, Some("--conversations-command")),
        (ACP_ID, None),
        (NEITHER_ID, Some("--no-list")),
        (BROKEN_ID, Some("--exit-on-start")),
    ] {
        write_descriptor(&providers, id, &workspace, flag);
    }
    let server = start_migrated_test_server().await;

    for (id, expected) in [
        (COMMAND_ID, "supported"),
        (ACP_ID, "supported"),
        (NEITHER_ID, "unsupported"),
        (BROKEN_ID, "error"),
    ] {
        let status = support(&server, id).await;
        assert_eq!(status["support"], expected, "{status}");
        assert_eq!(
            status["message"].is_string(),
            expected == "error",
            "{status}"
        );
    }
    assert!(
        !workspace.join(format!("{COMMAND_ID}.log")).exists(),
        "a declared command needs no ACP probe"
    );
    let probes = std::fs::read_to_string(workspace.join(format!("{ACP_ID}.log"))).unwrap();
    assert_eq!(probes, "initialize\n", "probed once for four requests");

    let refused = format!("{}/api/projects/1/imports/{NEITHER_ID}", server.base_url);
    let body = json!({ "session_ids": ["session-1"] });
    for request in [
        server.client.get(format!("{refused}/conversations")),
        server.client.post(&refused).json(&body),
    ] {
        let response = request.send().await.unwrap();
        assert_eq!(
            response.status(),
            400,
            "a provider without import is refused"
        );
    }

    let elsewhere = tempfile::tempdir().unwrap();
    for (id, sessions) in [
        (COMMAND_ID, &["command-1"][..]),
        (ACP_ID, &["session-1", "session-2", "session-3"][..]),
    ] {
        let adapter = provider_registry().adapter(id).expect("installed");
        let history = adapter.conversation_history().expect("history source");
        let directories = [elsewhere.path().to_path_buf(), workspace.clone()];
        let listed = history.list_conversations(&directories).await.unwrap();
        let ids: Vec<_> = listed.iter().map(|it| it.session_id.as_str()).collect();
        assert_eq!(ids, sessions, "{id}");
        assert!(listed.iter().all(|it| it.cwd == workspace));
        let other = history.list_conversations(&directories[..1]).await.unwrap();
        assert!(other.is_empty(), "{id}: {other:?}");
        assert!(read(id, &workspace, "unknown").await.is_none(), "{id}");
    }

    let command = read(COMMAND_ID, &workspace, "command-1").await.unwrap();
    assert_eq!(
        kinds(&command),
        ["text", "tool_call", "tool_result", "text"]
    );
    assert!(command.messages.iter().all(|it| it.created_at.is_some()));
    let acp = read(ACP_ID, &workspace, "session-1").await.unwrap();
    assert_eq!(
        kinds(&acp),
        ["text", "thinking", "tool_call", "tool_result", "text"]
    );
    assert!(acp.messages.iter().all(|it| it.created_at.is_none()));

    // The same conversations through the routes: listed, imported whole, and
    // not doubled by a sync, dated or not.
    sqlx::query("UPDATE projects SET path = ? WHERE id = 1")
        .bind(workspace.to_str().unwrap())
        .execute(&server.pool)
        .await
        .unwrap();
    for (id, session_id, messages) in [(COMMAND_ID, "command-1", 4), (ACP_ID, "session-1", 5)] {
        let imports = format!("{}/api/projects/1/imports/{id}", server.base_url);
        let get = |url: String| async { server.client.get(url).send().await.unwrap() };
        let listed: Value = get(format!("{imports}/conversations"))
            .await
            .json()
            .await
            .unwrap();
        let rows = listed["conversations"].as_array().unwrap();
        let row = rows.iter().find(|it| it["source_session_id"] == session_id);
        assert_eq!(row.unwrap()["location"]["kind"], "project", "{listed}");

        let body = serde_json::json!({ "session_ids": [session_id] });
        let request = server.client.post(&imports).json(&body);
        let started: Value = request.send().await.unwrap().json().await.unwrap();
        let job = started["job_id"].as_str().unwrap();
        let job_url = format!("{}/api/imports/jobs/{job}", server.base_url);
        let mut state = Value::Null;
        for _ in 0..200 {
            state = get(job_url.clone()).await.json().await.unwrap();
            if state["status"] == "done" {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        let feature_id = state["imported"][0]["feature_id"].as_i64();
        let feature_id = feature_id.unwrap_or_else(|| panic!("{id}: {state}"));

        let refresh = format!("{}/api/features/{feature_id}/refresh", server.base_url);
        let response = server.client.post(refresh).send().await.unwrap();
        let synced: Value = response.json().await.unwrap();
        assert_eq!(synced["added"], 0, "{id}: {synced}");
        let saved: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM agent_messages m JOIN agent_sessions s ON s.id = m.session_id \
             WHERE s.feature_id = ?",
        )
        .bind(feature_id)
        .fetch_one(&server.pool)
        .await
        .unwrap();
        assert_eq!(saved, messages, "{id}");

        // A history that names no model continues on the provider's default,
        // which is not said to have written its saved messages.
        let models: (Option<String>, Option<String>) = sqlx::query_as(
            "SELECT s.model, MAX(m.model) FROM agent_sessions s \
             JOIN agent_messages m ON m.session_id = s.id WHERE s.feature_id = ?",
        )
        .bind(feature_id)
        .fetch_one(&server.pool)
        .await
        .unwrap();
        let default = Some("fixture/default".to_string());
        let written_by = default.clone().filter(|_| id == COMMAND_ID);
        assert_eq!(models, (default, written_by), "{id}");
    }
}
