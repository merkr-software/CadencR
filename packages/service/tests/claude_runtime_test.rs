//! Run the real service assembly, adapter and SDK against one controllable CLI.
//! This binary owns its process-wide registry, CLI override and cache directory.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

use cadencr_service::domain::agents::{
    adapter::{AgentRuntimeAdapter, RuntimeMessageRx, RuntimeSlashCommandKind, RuntimeSpawnConfig},
    claude_code::{CLAUDE_CODE_ADAPTER, PROVIDER_ID},
    providers::provider_registry,
    runtime_adapter,
};
use cadencr_service::domain::settings_store;
use serde_json::json;

const CLI: &str = r#"#!/usr/bin/env python3
import json, pathlib, sys
if "--version" in sys.argv:
    print("2.1.0 (Claude Code)")
    sys.exit(0)

def send(**message):
    print(json.dumps(message), flush=True)

model = sys.argv[sys.argv.index("--model") + 1] if "--model" in sys.argv else None
turn = 0
for line in sys.stdin:
    msg = json.loads(line)
    if msg["type"] == "control_request":
        request = msg["request"]
        reply = {}
        if request["subtype"] == "initialize":
            with pathlib.Path(__file__).with_name("starts").open("a") as out:
                print(model or "probe", file=out)
            reply = {
                "models": [{"value": m, "displayName": m.title(), "resolvedModel": "wire-" + m}
                           for m in ("haiku", "sonnet")],
                "commands": [{"name": "local-skill", "description": "from CLI"}]
            }
        elif request["subtype"] == "mcp_status":
            reply = {"mcpServers": [{"name": "fixture", "status": "connected"}]}
        elif request["subtype"] == "set_model":
            model = request["model"]
        send(type="control_response", response={"subtype": "success",
             "request_id": msg["request_id"], "response": reply})
    elif msg["type"] == "user":
        turn += 1
        send(type="system", subtype="status", status="requesting", session_id="runtime", uuid=f"s{turn}")
        send(type="result", subtype="success", uuid=str(turn), session_id="runtime",
             duration_ms=1, duration_api_ms=1, is_error=False, num_turns=turn,
             result=f"{turn}:{model}", stop_reason="end_turn", total_cost_usd=0.0,
             usage={"input_tokens": 1, "output_tokens": 1, "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0}, modelUsage={model: {"contextWindow": turn * 100000}},
             permission_denials=[], structured_output=None)
"#;

async fn check_turn(rx: &mut RuntimeMessageRx, turn: u64, model: &str) {
    let adapter = runtime_adapter(PROVIDER_ID).unwrap();
    let mut started = false;
    loop {
        let event = rx.recv().await.expect("runtime closed").expect("SDK error");
        started |= cadencr_service::domain::session_status::event_starts_fresh_turn(&event);
        if event.is_result() {
            assert!(started, "requesting must start a fresh turn");
            assert_eq!(event.raw_json()["result"], format!("{turn}:{model}"));
            let window = Some(turn * 100_000);
            assert_eq!(
                adapter.context_window_for_event(&event, Some(model)),
                window
            );
            assert_eq!(
                CLAUDE_CODE_ADAPTER.context_window_for_model(model).await,
                window
            );
            break;
        }
    }
}

async fn check_commands(root: &Path) {
    let cwd = root.to_str().unwrap();
    let adapter = runtime_adapter(PROVIDER_ID).unwrap();
    let list = || adapter.runtime_slash_commands_for_profile(cwd, Some("isolated"));
    let first = list().await.unwrap();
    let entry = first.iter().find(|c| c.name == "local-skill").unwrap();
    assert_eq!(entry.kind, RuntimeSlashCommandKind::Command);
    let synced = root.join("config/skills/synced/bucket/local-skill");
    std::fs::create_dir_all(&synced).unwrap();
    std::fs::write(synced.join("SKILL.md"), "synced").unwrap();
    let isolated = list().await.unwrap();
    let entry = isolated.iter().find(|c| c.name == "local-skill").unwrap();
    assert_eq!(entry.kind, RuntimeSlashCommandKind::Skill);
    let default = adapter.runtime_slash_commands(cwd).await.unwrap();
    let entry = default.iter().find(|c| c.name == "local-skill").unwrap();
    assert_eq!(entry.kind, RuntimeSlashCommandKind::Command);

    let skill = root.join(".claude/skills/local-skill");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(
        skill.join("SKILL.md"),
        "---\ndescription: from disk\n---\nBody",
    )
    .unwrap();
    let next = list().await.unwrap();
    let entry = next.iter().find(|c| c.name == "local-skill").unwrap();
    assert_eq!(entry.kind, RuntimeSlashCommandKind::Skill);
    assert_eq!(entry.description.as_deref(), Some("from disk"));
}

#[tokio::test]
async fn warmup_and_two_turns_share_catalogs_and_switch_wire_models_in_place() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    // A user MCP server in ~/.claude.json would race the live mcp_status probe.
    // The warmup and the session both run with the default profile.
    std::env::set_var("CLAUDE_CONFIG_DIR", root.join("default-config"));
    cadencr_service::shared::app_paths::pin_roots(Some(root)).unwrap();
    settings_store::init(root.join("settings"));
    let cli = root.join("claude");
    std::fs::write(&cli, CLI).unwrap();
    std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
    let starts = root.join("starts");
    std::fs::write(&starts, "").unwrap();
    let registry = provider_registry();
    let (_, discovery) = registry
        .discoveries()
        .find(|(id, _)| *id == PROVIDER_ID)
        .unwrap();
    discovery.apply_override(Some(cli));
    let adapter = registry.adapter(PROVIDER_ID).unwrap();
    assert!(std::ptr::addr_eq(
        adapter.as_adapter(),
        &CLAUDE_CODE_ADAPTER
    ));
    cadencr_service::domain::agents::claude_code::profiles::upsert_profile(
        "isolated",
        &[(
            "CLAUDE_CONFIG_DIR".into(),
            root.join("config").display().to_string(),
        )]
        .into(),
    )
    .await
    .unwrap();

    tokio::time::timeout(Duration::from_secs(30), async {
        adapter.spawn_startup_warmup();
        // Wait for both background probes before the first foreground read.
        // Otherwise a missing warmup would also produce exactly two probes.
        while tokio::fs::read_to_string(&starts)
            .await
            .unwrap()
            .lines()
            .count()
            < 2
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let models = CLAUDE_CODE_ADAPTER.catalog_entry_live().await.models;
        assert_eq!(models[0].id, "haiku");
        check_commands(root).await;

        let mut session = adapter
            .spawn(
                json!("one"),
                RuntimeSpawnConfig {
                    cwd: root.to_path_buf(),
                    model: Some("Haiku".into()),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
        let mut rx = session.take_message_rx();
        check_turn(&mut rx, 1, "wire-haiku").await;
        assert_eq!(
            session.available_mcp_servers().await.unwrap()[0].name,
            "fixture"
        );
        session.set_model("Sonnet").await.unwrap();
        session.stream_input(json!("two")).await.unwrap();
        check_turn(&mut rx, 2, "wire-sonnet").await;
        session.close().await.unwrap();
    })
    .await
    .expect("Claude runtime did not finish");

    let windows = std::fs::read(root.join("cache/claude-code-context-windows.json")).unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&windows).unwrap(),
        json!({"wire-haiku": 100_000, "wire-sonnet": 200_000})
    );

    // One model probe and one commands probe, then one CLI for both turns.
    let starts = std::fs::read_to_string(starts).unwrap();
    assert_eq!(
        starts.lines().collect::<Vec<_>>(),
        ["probe", "probe", "wire-haiku"]
    );
}
