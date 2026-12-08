//! A prewarmed Codex runtime through the real adapter and a Codex app-server
//! subprocess (`tests/fixtures/fake_codex_conversation.py`). Own test binary:
//! the Codex binary override, `settings_store::init` and the environment that
//! names the fixture's method log are process-wide.

use std::path::{Path, PathBuf};
use std::time::Duration;

use cadencr_service::domain::agents::adapter::{AgentRuntimeSession, RuntimeSpawnConfig};
use cadencr_service::domain::agents::providers::provider_registry;
use serde_json::json;

/// A prewarmed runtime in `cwd`, its app-server logging methods to `log`.
async fn prewarmed(cwd: &Path, log: &Path) -> Box<dyn AgentRuntimeSession> {
    std::env::set_var("CADENCR_FAKE_CODEX_METHODS", log);
    provider_registry()
        .adapter("codex_cli")
        .expect("Codex adapter")
        .prewarm(RuntimeSpawnConfig {
            cwd: cwd.to_path_buf(),
            model: Some("qa-model".to_string()),
            ..RuntimeSpawnConfig::default()
        })
        .await
        .expect("Codex prewarms")
        .expect("the app-server starts")
}

fn methods(log: &Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(ToOwned::to_owned)
        .collect()
}

fn position(methods: &[String], method: &str) -> usize {
    methods
        .iter()
        .position(|logged| logged.split(' ').next() == Some(method))
        .unwrap_or_else(|| panic!("no {method} in {methods:?}"))
}

/// Opening a thread is what makes Codex send its warmup request to the model,
/// so a prewarmed runtime opens none before its first input; closed unused,
/// it has no thread to unsubscribe. Its first input opens the thread, starts
/// the turn, and only then reads the MCP statuses, which wait for every
/// server and must not hold the turn behind them. It reads the thread's own:
/// Cadencr's servers exist only there.
#[tokio::test]
async fn a_prewarmed_codex_runtime_opens_its_thread_at_the_first_input() {
    let settings = tempfile::tempdir().unwrap();
    cadencr_service::domain::settings_store::init(settings.path().to_path_buf());
    codex_app_server_sdk_rs::set_binary_override(Some(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/fake_codex_conversation.py")
            .canonicalize()
            .unwrap(),
    ));
    let cwd = tempfile::tempdir().unwrap();
    let cwd = cwd.path().canonicalize().unwrap();
    let logs = tempfile::tempdir().unwrap();

    let unused_log = logs.path().join("unused.log");
    let mut unused = prewarmed(&cwd, &unused_log).await;
    assert_eq!(unused.session_id().await, None);
    unused.close().await.expect("an unused runtime closes");
    let unused_methods = methods(&unused_log);
    assert!(unused_methods.iter().any(|method| method == "model/list"));
    assert!(
        !unused_methods
            .iter()
            .any(|method| method.starts_with("thread/")),
        "{unused_methods:?}"
    );

    let used_log = logs.path().join("used.log");
    let mut session = prewarmed(&cwd, &used_log).await;
    // As the prewarm slot does: the first input, then the stream.
    session
        .stream_input(json!("legacy"))
        .await
        .expect("the first input starts a turn");
    let mut stream = session.take_message_rx();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !stream.recv().await.unwrap().unwrap().is_result() {}
    })
    .await
    .expect("the turn completes");
    let thread_id = session.session_id().await.expect("the thread is open");
    session.close().await.expect("closes");

    let used = methods(&used_log);
    let thread = position(&used, "thread/start");
    let turn = position(&used, "turn/start");
    let statuses = position(&used, "mcpServerStatus/list");
    assert!(thread < turn && turn < statuses, "{used:?}");
    assert_eq!(used[statuses], format!("mcpServerStatus/list {thread_id}"));
    codex_app_server_sdk_rs::set_binary_override(None);
}
