//! Compatibility paths and host capabilities shared by all ACP adapters.

pub use cadencr_acp::*;

pub mod runtime {
    pub use cadencr_acp::runtime::*;
    #[cfg(test)]
    pub use cadencr_acp_runtime::runtime::{test_support, StandardAcpHooks};
}

use crate::domain::agents::builtin_mcp::trusted::CadencrMcpTrust;
use crate::domain::agents::provider_processes::{ProviderProcess, ProviderProcessScope};
use cadencr_acp::host::{AcpHost, HOSTS};

#[linkme::distributed_slice(HOSTS)]
static HOST: AcpHost = AcpHost {
    child_session: super::process_sessions::new,
    session_anchor: super::process_sessions::session_anchor,
    track_launcher: |pid| {
        ProviderProcess::register(pid, ProviderProcessScope::Launcher)
            .map(|guard| Box::new(guard) as Box<dyn Send>)
    },
    is_shutting_down: crate::shared::shutdown_flag::is_shutting_down,
    mcp_approval: |servers, foreign| {
        let trust =
            CadencrMcpTrust::injected_in(servers).shadowed_by(foreign.iter().map(String::as_str));
        if trust.is_trusted() {
            Some(std::sync::Arc::new(move |tool, automatic| {
                trust.allows_in_mode(tool, automatic)
            }))
        } else {
            None
        }
    },
    #[cfg(unix)]
    observe_mcp: crate::domain::agents::builtin_mcp::connection::attach,
};

#[cfg(test)]
mod tests {
    use crate::domain::agents::adapter::{
        RuntimeEventMetadata, RuntimePermissionMode, RuntimeSubagentStatus,
    };
    use crate::domain::subagents::tracker::SubagentTracker;
    use cadencr_acp::runtime::events_stream_blocks::EventIndexer;
    use cadencr_acp::runtime::provider_hooks::AcpProviderHooks;
    use cadencr_acp_runtime::runtime::events_tool_call::map_tool_call_start;
    use cadencr_acp_runtime::runtime::events_tool_call_update::map_tool_call_update;
    use serde_json::{json, Value};

    struct Carrier;
    impl AcpProviderHooks for Carrier {
        fn normalize_tool_name(&self, raw: &str) -> String {
            raw.into()
        }
        fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
            input
        }
        fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
            None
        }
        fn subagent_carrier_alias(&self, raw: &str) -> Option<String> {
            (raw == "agents.spawn").then(|| "Agent".to_string())
        }
    }
    #[test]
    fn declared_carrier_launches_with_initial_input_and_settles_without_result() {
        let mut indexer = EventIndexer::default();
        let mut tracker = SubagentTracker::default();
        let started = map_tool_call_start(
            &json!({
                "toolCallId": "spawn-1",
                "parentToolCallId": "parent-1",
                "name": "agents.spawn",
                "kind": "other",
                "rawInput": { "prompt": "Inspect the logs", "agent_type": "reviewer" }
            }),
            &mut indexer,
            RuntimeEventMetadata::default(),
            &Carrier,
        );
        let changes = tracker.observe(&started.events[0]);
        assert_eq!(changes.len(), 1);
        let launch = &changes[0];
        assert_eq!(launch.tool_use_id, "spawn-1");
        assert_eq!(launch.parent_tool_use_id.as_deref(), Some("parent-1"));
        assert_eq!(launch.patch.status, Some(RuntimeSubagentStatus::Running));
        assert_eq!(launch.patch.prompt.as_deref(), Some("Inspect the logs"));
        assert_eq!(launch.patch.agent_type.as_deref(), Some("reviewer"));
        assert_eq!(indexer.tool_name_for("spawn-1"), Some("agents.spawn"));

        let completed = map_tool_call_update(
            &json!({ "toolCallId": "spawn-1", "status": "completed" }),
            &mut indexer,
            RuntimeEventMetadata::default(),
            &Carrier,
        );
        let changes = tracker.observe(&completed.events[0]);
        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].tool_use_id, "spawn-1");
        assert_eq!(
            changes[0].patch.status,
            Some(RuntimeSubagentStatus::Completed)
        );
        assert!(tracker.live_tool_use_ids().is_empty());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn side_channel_requires_a_verified_attachment_and_an_unambiguous_inventory() {
        use super::runtime::{spawn_acp_runtime_session, AcpRuntimeSpawnArgs};
        use crate::domain::agents::adapter::{
            RuntimeError, RuntimeEvent, RuntimeMcpServerConfig, RuntimeSpawnConfig,
        };
        use crate::domain::agents::builtin_mcp::trusted::test_support::injected_browser_servers;
        use cadencr_acp::host::McpApproval;
        use std::path::Path;
        use std::sync::Arc;
        use tokio::{process::Command, sync::mpsc, task::JoinHandle};

        struct Inventory {
            foreign: Option<Vec<String>>,
            observed: std::sync::OnceLock<McpApproval>,
        }

        #[async_trait::async_trait]
        impl AcpProviderHooks for Inventory {
            fn normalize_tool_name(&self, name: &str) -> String {
                name.into()
            }
            fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
                input
            }
            fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
                None
            }
            async fn foreign_mcp_servers(&self, _: &Path) -> Option<Vec<String>> {
                self.foreign.clone()
            }
            fn start_side_channel(
                &self,
                _: &str,
                _: &Path,
                _: Option<u64>,
                approval: McpApproval,
                _: mpsc::Sender<Result<RuntimeEvent, RuntimeError>>,
            ) -> Option<JoinHandle<()>> {
                assert!(self.observed.set(approval).is_ok());
                None
            }
        }

        let temp = tempfile::tempdir().unwrap();
        for (verified, foreign, expect_access) in [
            (true, Some(vec![]), true),
            (true, Some(vec!["cadencr_browser".into()]), false),
            (true, None, false),
            (false, Some(vec![]), false),
        ] {
            let mut servers = injected_browser_servers();
            if !verified {
                let RuntimeMcpServerConfig::Stdio { command, .. } =
                    servers.get_mut("cadencr-browser").unwrap();
                *command = "/other/server".into();
            }
            let mut command = Command::new("python3");
            command
                .arg(
                    Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("../service/tests/fixtures/fake_acp_agent.py"),
                )
                .arg("run");
            let hooks = Arc::new(Inventory {
                foreign,
                observed: Default::default(),
            });
            let mut session = spawn_acp_runtime_session(AcpRuntimeSpawnArgs {
                command,
                child_session: None,
                spawn_guard: None,
                client_info: Default::default(),
                stderr_policy: Default::default(),
                process_tree_policy: Default::default(),
                config: RuntimeSpawnConfig {
                    cwd: temp.path().to_path_buf(),
                    mcp_servers: Some(servers),
                    ..Default::default()
                },
                initial_content: Value::Null,
                context_window: None,
                wire_transform: None,
                hooks: hooks.clone(),
            })
            .await
            .unwrap();
            session.close().await.unwrap();
            let approval = hooks.observed.get().expect("side channel started");
            assert_eq!(
                approval.allows_in_mode("mcp__cadencr-browser__browser_open_url", false),
                expect_access
            );
            assert!(!approval.allows_in_mode("mcp__cadencr-browser__browser_evaluate", true));
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn attached_mcp_selects_the_native_id_until_the_session_enters_plan() {
        use crate::domain::agents::adapter::RuntimeMcpServerConfig;
        use crate::domain::agents::builtin_mcp::trusted::test_support::injected_servers;
        use agent_client_protocol::schema::v1::{SessionConfigOption, SessionConfigSelectOption};
        use cadencr_acp::host::{host, McpApproval};
        use cadencr_acp_runtime::runtime::{
            server_requests::spawn_event_loop,
            test_support::{
                build_in_memory_client, event_loop_config, read_request, snapshot_from_options,
                write_json_frame, AcpSessionConfigState,
            },
        };
        use std::sync::Arc;
        use tokio::sync::mpsc;
        struct Modes;
        #[async_trait::async_trait]
        impl AcpProviderHooks for Modes {
            fn normalize_tool_name(&self, name: &str) -> String {
                name.into()
            }
            fn normalize_tool_input(&self, _: &str, input: Value) -> Value {
                input
            }
            fn mode_for_permission_mode(&self, _: RuntimePermissionMode) -> Option<String> {
                None
            }
            fn mode_config_id(&self) -> Option<String> {
                Some("mode".into())
            }
            fn permission_mode_for_mode_id(&self, mode: &str) -> Option<RuntimePermissionMode> {
                match mode {
                    "auto" => Some(RuntimePermissionMode::Auto),
                    "plan" => Some(RuntimePermissionMode::Plan),
                    _ => None,
                }
            }
        }
        let mut servers = injected_servers(&["workspace"]);
        let trust = McpApproval::for_servers(Some(&servers), &[]);
        let connections = (host().observe_mcp)(Some(&mut servers));
        let RuntimeMcpServerConfig::Stdio { env: Some(env), .. } = &servers["cadencr-workspace"]
        else {
            panic!("missing socket")
        };
        let _stream = tokio::net::UnixStream::connect(&env["CADENCR_MCP_STATUS_SOCKET"])
            .await
            .unwrap();
        let mut cfg = event_loop_config("/tmp".into());
        cfg.connected_mcp = connections.observed();
        tokio::time::timeout(
            std::time::Duration::from_secs(2),
            connections.receiver().wait_for(|states| {
                states["cadencr-workspace"] == cadencr_acp::connection::ConnectionState::Connected
            }),
        )
        .await
        .unwrap()
        .unwrap();
        cfg.hooks = Arc::new(Modes);
        cfg.session_config = AcpSessionConfigState::new(
            snapshot_from_options(&[SessionConfigOption::select(
                "mode",
                "Mode",
                "auto",
                vec![
                    SessionConfigSelectOption::new("auto", "Auto"),
                    SessionConfigSelectOption::new("plan", "Plan"),
                ],
            )]),
            cfg.hooks.clone(),
        );
        cfg.attached_mcp = trust.clone();
        cfg.browser_trust = trust;
        let (client, mut stdout, mut stdin) = build_in_memory_client().await;
        let (tx, mut rx) = mpsc::channel(32);
        let _loop = spawn_event_loop(client.clone(), client.subscribe_reliable(), tx, cfg);
        let tool = "mcp__cadencr-workspace__workspace_list_projects";
        let mut req = json!({"jsonrpc":"2.0", "id":"first","method":"session/request_permission","params":{
            "sessionId":"s-1","_meta":{"cadencr":{"attachedMcpApproval":tool}},
            "toolCall":{"toolCallId":"call","name":tool,"title":tool,"kind":"other","rawInput":{}},
            "options":[{"optionId":"persistent","name":"Always","kind":"allow_always"},{"optionId":"native-once","name":"Once","kind":"allow_once"}]
        }});
        write_json_frame(&mut stdout, req.clone()).await;
        assert_eq!(
            tokio::time::timeout(std::time::Duration::from_secs(5), read_request(&mut stdin))
                .await
                .unwrap()["result"]["outcome"]["optionId"],
            "native-once"
        );
        for (id, plan) in [("unverified", false), ("in-plan", true)] {
            req["id"] = id.into();
            if plan {
                write_json_frame(&mut stdout, json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"current_mode_update","currentModeId":"plan"}}})).await;
                write_json_frame(&mut stdout, json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"child","update":{"sessionUpdate":"current_mode_update","currentModeId":"auto"}}})).await;
                req["params"]["_meta"] = json!({"cadencr":{"attachedMcpApproval":tool}});
            } else {
                req["params"]["_meta"] = json!({});
            }
            write_json_frame(&mut stdout, req.clone()).await;
            tokio::time::timeout(std::time::Duration::from_secs(2), async {
                loop {
                    let event = rx.recv().await.unwrap().unwrap();
                    if event.raw_json()["type"] == "acp_permission_request" {
                        assert_eq!(event.raw_json()["request_id"], id);
                        break;
                    }
                }
            })
            .await
            .expect("the native request should reach the user");
        }
    }
}
