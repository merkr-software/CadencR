//! Exercise the assembled adapter, discovery override, and both generations on
//! real stdio. This test binary owns its own process-wide CLI discovery cache.
#![cfg(unix)]

use cadencr_service::domain::agents::{
    adapter::{
        AgentRuntimeSession, RuntimeContentDelta, RuntimePermissionMode, RuntimeSpawnConfig,
        RuntimeStreamEvent, RuntimeUserShellStrategy,
    },
    opencode::{OPENCODE_BINDINGS, PROVIDER_ID},
    providers::provider_registry,
    runtime_adapter,
};
use serde_json::{json, Value};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::Duration;

const CLI: &str = r#"#!/usr/bin/env python3
import json, sys
from pathlib import Path
root = Path(__file__).parent
if sys.argv[1:] == ["--version"]:
    print((root / "version").read_text())
    sys.exit(0)
if sys.argv[1:3] == ["debug", "config"]:
    print('[{"info":{"mcp":{"servers":{}}}}]' if "--standalone" in sys.argv else '{"mcp":{}}')
    sys.exit(0)
assert sys.argv[1] == "acp", sys.argv
with (root / "wire").open("w") as wire:
    def record(data):
        print(json.dumps(data), file=wire, flush=True)
    record(sys.argv[1:])
    for line in sys.stdin:
        request = json.loads(line)
        method = request.get("method")
        params = request.get("params", {})
        result = {}
        if method == "initialize":
            record(params["clientCapabilities"])
            result = {"protocolVersion":1,"agentCapabilities":{"sessionCapabilities":{"close":{}}}}
        elif method == "session/new":
            result = {"sessionId":root.name}
        elif method == "session/set_mode":
            record(params["modeId"])
        elif method == "session/prompt":
            record(params["prompt"][0]["text"])
            update = {"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"reply-"+root.name}}
            print(json.dumps({"jsonrpc":"2.0","method":"session/update",
                              "params":{"sessionId":root.name,"update":update}}),flush=True)
            result = {"stopReason":"end_turn"}
        elif method == "session/close":
            record(params["sessionId"])
        if "id" in request:
            print(json.dumps({"jsonrpc":"2.0","id":request["id"],"result":result}),flush=True)
"#;

async fn start(root: &Path, version: &str) -> Box<dyn AgentRuntimeSession> {
    let binary = root.join("opencode");
    fs::create_dir(root).unwrap();
    fs::write(&binary, CLI).unwrap();
    fs::write(root.join("version"), version).unwrap();
    fs::set_permissions(&binary, fs::Permissions::from_mode(0o700)).unwrap();
    let (_, discovery) = provider_registry()
        .discoveries()
        .find(|(id, _)| *id == PROVIDER_ID)
        .unwrap();
    assert_eq!(discovery.setting_key(), "opencode_cli_path");
    discovery.apply_override(Some(binary));

    let adapter = runtime_adapter(PROVIDER_ID).unwrap();
    let capabilities = adapter.provider_capabilities();
    assert!(capabilities.supports_permission_mode(&RuntimePermissionMode::Plan));
    assert!(capabilities
        .supports_permission_mode(&RuntimePermissionMode::OpenCodeAgent("review".into())));
    assert!(!capabilities.supports_permission_mode(&RuntimePermissionMode::BypassPermissions));
    let mut session = adapter
        .spawn(
            json!("hello"),
            RuntimeSpawnConfig {
                cwd: root.to_owned(),
                permission_mode: Some(RuntimePermissionMode::Plan),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let mut stream = session.take_message_rx();
    assert!(stream.recv().await.unwrap().unwrap().init().is_some());
    let id = root.file_name().unwrap().to_str().unwrap();
    let mut reply = String::new();
    while let Some(event) = stream.recv().await {
        let event = event.unwrap();
        assert!(event.provider_error().is_none());
        if let Some(RuntimeStreamEvent::ContentBlockDelta {
            delta: RuntimeContentDelta::Text { text },
            ..
        }) = event.stream_event()
        {
            reply.push_str(text);
        }
        if event.is_result() {
            assert_eq!(reply, format!("reply-{id}"));
            assert_eq!(event.session_id(), Some(id));
            assert!(!event.is_detached_reply_end());
            assert!(event.result_error().is_none());
            assert_eq!(event.raw_json()["stop_reason"], "end_turn");
            return session;
        }
    }
    panic!("OpenCode ended without a turn result")
}

fn wire(root: &Path) -> Vec<Value> {
    fs::read_to_string(root.join("wire"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[tokio::test]
async fn registered_opencode_switches_generation_and_closes_both_sessions_independently() {
    let temp = tempfile::tempdir().unwrap();
    let v1 = temp.path().join("v1");
    let v2 = temp.path().join("v2");
    let adapter = runtime_adapter(PROVIDER_ID).unwrap();
    tokio::time::timeout(Duration::from_secs(30), async {
        let mut native = start(&v1, "1.19.6").await;
        assert_eq!(
            adapter.user_shell_strategy(),
            RuntimeUserShellStrategy::ProviderNative
        );
        assert_eq!((OPENCODE_BINDINGS[0].update_package)().await, "opencode-ai");
        let mut private = start(&v2, "2.3.2").await;
        assert_eq!(
            adapter.user_shell_strategy(),
            RuntimeUserShellStrategy::CadencrManaged
        );
        assert_eq!(
            (OPENCODE_BINDINGS[0].update_package)().await,
            "@opencode/cli"
        );
        tokio::try_join!(native.close(), private.close()).unwrap();
    })
    .await
    .expect("OpenCode sessions must settle and close");

    let native = wire(&v1);
    let private = wire(&v2);
    assert_eq!(native[0][1], "--cwd");
    assert_eq!(native[0][4], "127.0.0.1");
    assert_eq!(native[0][5], "--port");
    assert_ne!(native[0][6].as_str().unwrap().parse::<u16>().unwrap(), 0);
    assert_eq!(private[0], json!(["acp"]));
    let children = "opencode/child-session-updates";
    assert!(native[1]["_meta"][children].is_null());
    assert_eq!(private[1]["_meta"][children], true);
    assert_eq!(private[1]["elicitation"]["form"], json!({}));
    for (records, id) in [(native, "v1"), (private, "v2")] {
        assert_eq!(records[2..], [json!("plan"), json!("hello"), json!(id)]);
    }
}
