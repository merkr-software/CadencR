//! Exercise real server handlers over JSON-RPC, including Claude Code's
//! discovery-first startup. No CLI binary, model, or on-disk database is needed.
//!
//! Own test binary: every client initializes the same isolated settings dir,
//! kept alive across tests so shared fallback settings cannot affect dispatch.

mod support;

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
use cadencr_service::domain::agents::builtin_mcp::AgentType;
use cadencr_service::domain::mcp::{
    control_grant::McpControlServer,
    servers::{create_mcp_server, McpServer},
    McpContext,
};
use cadencr_service::shared::security::{BROWSER_BRIDGE_TOKEN_ENV, BROWSER_BRIDGE_URL_ENV};
use rmcp::ServiceExt;
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, ReadHalf, WriteHalf};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

use support::mcp_service::served_mcp_context;

const IO_TIMEOUT: Duration = Duration::from_secs(5);
const MODERN_VERSION: &str = "2026-07-28";

struct WireClient {
    reader: BufReader<ReadHalf<DuplexStream>>,
    writer: WriteHalf<DuplexStream>,
    server: JoinHandle<()>,
}

impl WireClient {
    fn connect(agent: AgentType) -> Self {
        let pool = sqlx::SqlitePool::connect_lazy("sqlite::memory:").unwrap();
        let ctx = Arc::new(McpContext::builder().read_pool(pool).feature_id(1).build());
        Self::with_context(agent, ctx)
    }

    fn with_context(agent: AgentType, ctx: Arc<McpContext>) -> Self {
        static SETTINGS_DIR: OnceLock<tempfile::TempDir> = OnceLock::new();
        SETTINGS_DIR.get_or_init(|| {
            let dir = tempfile::tempdir().unwrap();
            cadencr_service::domain::settings_store::init(dir.path().to_path_buf());
            dir
        });
        let server = create_mcp_server(agent, ctx);
        let (client_io, server_io) = tokio::io::duplex(65536);
        let server = tokio::spawn(async move {
            match server {
                McpServer::Browser(s) => s.serve(server_io).await.unwrap().waiting().await,
                McpServer::Project(s) => s.serve(server_io).await.unwrap().waiting().await,
                McpServer::Workspace(s) => s.serve(server_io).await.unwrap().waiting().await,
            }
            .unwrap();
        });
        let (reader, writer) = tokio::io::split(client_io);
        Self {
            reader: BufReader::new(reader),
            writer,
            server,
        }
    }

    async fn send(&mut self, message: Value) {
        let line = format!("{message}\n");
        tokio::time::timeout(IO_TIMEOUT, self.writer.write_all(line.as_bytes()))
            .await
            .expect("MCP write timed out")
            .unwrap();
    }

    async fn request(&mut self, id: Value, method: &str, params: Value) -> Value {
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))
            .await;
        let mut line = String::new();
        tokio::time::timeout(IO_TIMEOUT, self.reader.read_line(&mut line))
            .await
            .expect("MCP response timed out")
            .unwrap();
        let mut response: Value = serde_json::from_str(&line).expect("MCP JSON response");
        assert_eq!(response["id"], id, "{response}");
        assert!(response.get("error").is_none(), "{response}");
        response["result"].take()
    }
}

impl Drop for WireClient {
    fn drop(&mut self) {
        self.server.abort();
    }
}

fn modern_meta() -> Value {
    json!({
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": {"name": "protocol-test", "version": "1"}
    })
}

fn assert_tool_catalog(agent: AgentType, result: &Value) {
    let tools = result["tools"].as_array().expect("tools array");
    // Keep the expected public contract independent of the production catalogs.
    let expected: &[&str] = match agent {
        AgentType::Browser => &[
            "browser_list_tabs",
            "browser_open_url",
            "browser_open_external_url",
            "browser_get_console",
            "browser_get_network",
            "browser_get_snapshot",
            "browser_screenshot",
            "browser_click",
            "browser_fill",
            "browser_hover",
            "browser_type",
            "browser_keypress",
            "browser_wait_for",
            "browser_evaluate",
            "browser_select_element_context",
        ],
        AgentType::Project => &[
            "project_list_sessions",
            "project_read_session",
            "project_read_session_tail",
            "project_get_session_status",
            "project_read_session_outcomes",
            "project_get_worktree_status",
            "project_find_related_sessions",
            "project_compare_sessions",
            "project_link_sessions",
            "project_list_agent_providers",
            "project_spawn_session",
            "project_send_session_message",
            "project_list_pending_gates",
            "project_respond_gate",
            "project_create_schedule",
            "project_list_schedules",
            "project_update_schedule",
            "project_delete_schedule",
            "project_archive_session",
            "project_merge_session",
            "project_get_settings",
            "project_update_settings",
            "project_get_ui_catalog",
            "project_ask_ui",
            "project_visual_create",
            "project_visual_edit",
            "project_visual_read",
            "project_report_review_findings",
            "project_set_goal",
        ],
        AgentType::Workspace => &[
            "workspace_list_projects",
            "workspace_list_conversations",
            "workspace_read_session",
            "workspace_read_sessions",
            "workspace_read_session_outcomes",
            "workspace_session_graph",
            "workspace_recent_activity",
            "workspace_send_session_message",
            "workspace_update_session",
            "workspace_archive_session",
            "workspace_unarchive_session",
            "workspace_get_settings",
            "workspace_update_settings",
        ],
    };
    let actual: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().expect("tool name"))
        .collect();
    assert_eq!(actual, expected, "{} catalog", agent.short_name());
}

/// The annotations clients base their approvals on, spelled as on the wire.
fn assert_tool_annotations(agent: AgentType, result: &Value) {
    let tools = result["tools"].as_array().expect("tools array");
    // Keep the expected public contract independent of the production lists.
    let read_only: &[&str] = match agent {
        AgentType::Browser => &[
            "browser_get_console",
            "browser_get_network",
            "browser_list_tabs",
        ],
        AgentType::Project => &[
            "project_compare_sessions",
            "project_find_related_sessions",
            "project_get_session_status",
            "project_get_settings",
            "project_get_ui_catalog",
            "project_get_worktree_status",
            "project_list_agent_providers",
            "project_list_pending_gates",
            "project_list_schedules",
            "project_list_sessions",
            "project_read_session",
            "project_read_session_outcomes",
            "project_read_session_tail",
            "project_visual_read",
        ],
        AgentType::Workspace => &[
            "workspace_get_settings",
            "workspace_list_conversations",
            "workspace_list_projects",
            "workspace_read_session",
            "workspace_read_session_outcomes",
            "workspace_read_sessions",
            "workspace_recent_activity",
            "workspace_session_graph",
        ],
    };
    let additive = [
        "project_ask_ui",
        "project_report_review_findings",
        "project_visual_create",
        "project_visual_edit",
    ];
    for tool in tools {
        let name = tool["name"].as_str().expect("tool name");
        let hints = &tool["annotations"];
        if read_only.contains(&name) {
            // What a page or a provider CLI says comes from outside CadencR.
            let open_world = agent == AgentType::Browser || name == "project_list_agent_providers";
            assert_eq!(
                *hints,
                json!({"readOnlyHint": true, "openWorldHint": open_world}),
                "{name}"
            );
        } else if additive.contains(&name) {
            assert_eq!(
                *hints,
                json!({"readOnlyHint": false, "destructiveHint": false, "openWorldHint": false}),
                "{name}"
            );
        } else {
            // Nothing that lets a client skip its approval.
            assert_eq!(*hints, json!({"readOnlyHint": false}), "{name}");
        }
    }
}

#[tokio::test]
async fn discovery_first_lists_tools_and_dispatches_calls_for_every_server() {
    for &agent in AgentType::ALL {
        let mut client = WireClient::connect(agent);
        let discovery = client
            .request(
                json!("probe"),
                "server/discover",
                json!({"_meta": modern_meta()}),
            )
            .await;
        assert!(discovery["supportedVersions"]
            .as_array()
            .unwrap()
            .contains(&json!(MODERN_VERSION)));
        assert_eq!(discovery["resultType"], "complete");
        assert_eq!(discovery["cacheScope"], "private");
        assert_eq!(discovery["ttlMs"], 0);
        // Server instructions ride in every model request of some clients;
        // the orchestration contract lives in the tool descriptions instead.
        assert!(discovery.get("instructions").is_none());

        let tools = client
            .request(json!(1), "tools/list", json!({"_meta": modern_meta()}))
            .await;
        assert_tool_catalog(agent, &tools);
        assert_tool_annotations(agent, &tools);
        // SEP-2549 requires these fields. Omitting them caused issue #208.
        assert_eq!(tools["resultType"], "complete");
        assert_eq!(tools["ttlMs"], 0);
        assert_eq!(tools["cacheScope"], "private");

        // An unknown tool exercises dispatch without touching a browser or session.
        let call = client
            .request(
                json!(2),
                "tools/call",
                json!({"name": "unknown_test_tool", "arguments": {}, "_meta": modern_meta()}),
            )
            .await;
        assert_eq!(call["resultType"], "complete");
        assert_eq!(call["isError"], true);
        assert!(call["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Unknown tool"));
    }
}

#[tokio::test]
async fn legacy_clients_still_initialize_and_list_tools_without_metadata() {
    for &agent in AgentType::ALL {
        for version in ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"] {
            let mut client = WireClient::connect(agent);
            let init = client
                .request(
                    json!(0),
                    "initialize",
                    json!({
                        "protocolVersion": version,
                        "capabilities": {},
                        "clientInfo": {"name": "legacy-test", "version": "1"}
                    }),
                )
                .await;
            assert_eq!(init["protocolVersion"], version);
            assert_eq!(
                init["serverInfo"]["name"],
                format!("cadencr-{}", agent.short_name())
            );
            client
                .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
                .await;
            let tools = client.request(json!(1), "tools/list", json!({})).await;
            assert_tool_catalog(agent, &tools);
            assert_tool_annotations(agent, &tools);
            assert!(tools.get("resultType").is_none(), "{tools}");
        }
    }
}

/// A valid call must reach the database-backed handler and return its data,
/// both after modern discovery and after legacy initialization.
#[tokio::test]
async fn real_workspace_tool_succeeds_over_modern_and_legacy_wire() {
    let pool = support::mcp_control::seeded_control_pool().await;
    let ctx = served_mcp_context(pool, McpControlServer::Workspace, 42, 777).await;

    for modern in [true, false] {
        let mut client = WireClient::with_context(AgentType::Workspace, ctx.clone());
        let metadata = if modern {
            client
                .request(json!(0), "server/discover", json!({"_meta": modern_meta()}))
                .await;
            json!({"_meta": modern_meta()})
        } else {
            client
                .request(
                    json!(0),
                    "initialize",
                    json!({
                        "protocolVersion": "2025-11-25",
                        "capabilities": {},
                        "clientInfo": {"name": "legacy-test", "version": "1"}
                    }),
                )
                .await;
            client
                .send(json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
                .await;
            json!({})
        };

        // Repeat on the same connection to cover dispatch after the first call.
        for id in [1, 3] {
            let tools = client
                .request(json!(id), "tools/list", metadata.clone())
                .await;
            assert_tool_catalog(AgentType::Workspace, &tools);
            let mut params = metadata.clone();
            params["name"] = json!("workspace_list_projects");
            params["arguments"] = json!({});
            let call = client.request(json!(id + 1), "tools/call", params).await;
            assert_eq!(call["isError"], false, "{call}");
            if modern {
                assert_eq!(call["resultType"], "complete");
            } else {
                assert!(call.get("resultType").is_none(), "{call}");
            }
            assert_eq!(call["content"][0]["type"], "text");
            let body: Value =
                serde_json::from_str(call["content"][0]["text"].as_str().unwrap()).unwrap();
            let projects = body["projects"].as_array().expect("projects array");
            assert_eq!(projects.len(), 1);
            assert_eq!(projects[0]["id"], 7);
            assert_eq!(projects[0]["name"], "Proj");
            assert_eq!(projects[0]["path"], "/tmp/proj");
        }
    }
}

static ENV_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct EnvRestore {
    prev_url: Option<String>,
    prev_token: Option<String>,
    _lock: tokio::sync::MutexGuard<'static, ()>,
}

impl EnvRestore {
    async fn set_bridge(url: &str, token: &str) -> Self {
        let _lock = ENV_LOCK.lock().await;
        let prev_url = std::env::var(BROWSER_BRIDGE_URL_ENV).ok();
        let prev_token = std::env::var(BROWSER_BRIDGE_TOKEN_ENV).ok();
        std::env::set_var(BROWSER_BRIDGE_URL_ENV, url);
        std::env::set_var(BROWSER_BRIDGE_TOKEN_ENV, token);
        Self {
            prev_url,
            prev_token,
            _lock,
        }
    }
}

impl Drop for EnvRestore {
    fn drop(&mut self) {
        match &self.prev_url {
            Some(v) => std::env::set_var(BROWSER_BRIDGE_URL_ENV, v),
            None => std::env::remove_var(BROWSER_BRIDGE_URL_ENV),
        }
        match &self.prev_token {
            Some(v) => std::env::set_var(BROWSER_BRIDGE_TOKEN_ENV, v),
            None => std::env::remove_var(BROWSER_BRIDGE_TOKEN_ENV),
        }
    }
}

#[tokio::test]
async fn browser_list_tabs_schema_has_no_tab_id_and_omitted_arguments_forward_empty_object() {
    let captured: Arc<Mutex<Option<Value>>> = Arc::new(Mutex::new(None));
    let captured_for_handler = captured.clone();
    let app = Router::new().route(
        "/",
        post(move |Json(body): Json<Value>| {
            let captured = captured_for_handler.clone();
            async move {
                *captured.lock().unwrap() = Some(body.clone());
                if !body["args"].is_object() {
                    return (StatusCode::BAD_REQUEST, "Expected args object.").into_response();
                }
                (StatusCode::OK, Json(json!({ "text": "{\"tabs\":[]}" }))).into_response()
            }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let bridge_server = tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let _env_guard = EnvRestore::set_bridge(&format!("http://{addr}/"), "test-bridge-token").await;

    let mut client = WireClient::connect(AgentType::Browser);
    client
        .request(json!(0), "server/discover", json!({"_meta": modern_meta()}))
        .await;

    let tools = client
        .request(json!(1), "tools/list", json!({"_meta": modern_meta()}))
        .await;
    let list_tabs = tools["tools"]
        .as_array()
        .expect("tools array")
        .iter()
        .find(|tool| tool["name"] == "browser_list_tabs")
        .expect("browser_list_tabs tool");
    let properties = list_tabs["inputSchema"]["properties"]
        .as_object()
        .expect("browser_list_tabs properties");
    assert!(
        properties.is_empty(),
        "unexpected properties: {properties:?}"
    );
    assert!(!properties.contains_key("tab_id"));

    // Omit `arguments` entirely so the server receives `arguments: None`.
    let call = client
        .request(
            json!(2),
            "tools/call",
            json!({"name": "browser_list_tabs", "_meta": modern_meta()}),
        )
        .await;
    assert_eq!(call["isError"], false, "{call}");
    assert_eq!(call["content"][0]["text"], "{\"tabs\":[]}");

    let forwarded = captured
        .lock()
        .unwrap()
        .clone()
        .expect("bridge received request");
    assert_eq!(forwarded["tool_name"], "browser_list_tabs");
    assert_eq!(forwarded["args"], json!({}));
    assert_eq!(forwarded["feature_id"], 1);

    bridge_server.abort();
}

#[tokio::test]
async fn project_spawn_uses_the_caller_grant_and_validates_before_creating_a_session() {
    let pool = support::mcp_control::seeded_control_pool().await;
    let _project = support::mcp_control::temp_project_path(&pool).await;
    sqlx::query("UPDATE agent_sessions SET runtime_provider = 'claude_code', permission_mode = 'plan' WHERE id = 777")
        .execute(&pool).await.unwrap();
    let ctx = served_mcp_context(pool.clone(), McpControlServer::Project, 42, 777).await;
    let mut client = WireClient::with_context(AgentType::Project, ctx);
    client
        .request(json!(0), "server/discover", json!({"_meta": modern_meta()}))
        .await;
    let spawn = |arguments: Value| {
        json!({
            "name": "project_spawn_session", "arguments": arguments, "_meta": modern_meta()
        })
    };
    let denied = client
        .request(
            json!(1),
            "tools/call",
            spawn(json!({
                "title": "Rejected", "branch": {"mode": "reuse_worktree", "reuse_branch": "  "}
            })),
        )
        .await;
    assert_eq!(denied["isError"], true, "{denied}");
    let error = denied["content"][0]["text"]
        .as_str()
        .unwrap()
        .strip_prefix("Control endpoint returned 400 Bad Request: ")
        .unwrap();
    let error: Value = serde_json::from_str(error).unwrap();
    assert_eq!(error["code"], "BAD_REQUEST");
    assert_eq!(
        error["error"],
        "Bad request: branch.reuse_branch is required for reuse_worktree"
    );
    let counts: (i64, i64) = sqlx::query_as(
        "SELECT (SELECT COUNT(*) FROM features), (SELECT COUNT(*) FROM agent_sessions)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(counts, (1, 1));

    let result = client
        .request(
            json!(2),
            "tools/call",
            spawn(json!({
                "title": "Child", "source_feature_id": 9, "source_session_id": 10,
                "provider": "claude_code", "permission_mode": "inherit",
                "follow": {"completion": false}, "await_result": true
            })),
        )
        .await;
    assert_eq!(result["isError"], false, "{result}");
    let child: Value =
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        child["follow"],
        json!({
            "gates": true, "completion": false, "delivery": "steer_current_turn", "pollingRequired": false
        })
    );
    let children: Vec<(i64, String)> = sqlx::query_as(
        "SELECT s.id, s.permission_mode FROM agent_sessions s
         JOIN agent_session_links l ON l.target_session_id = s.id
         WHERE l.source_session_id = 777 AND l.link_type = 'spawned'",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(
        children,
        [(child["sessionId"].as_i64().unwrap(), "plan".to_string())]
    );
}
