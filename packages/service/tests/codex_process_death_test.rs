//! A Codex app-server killed mid-turn, through the real adapter and the
//! fixture app-server (`tests/fixtures/fake_codex_conversation.py`). Own test
//! binary: the Codex binary override and `settings_store::init` are
//! process-wide.

use std::path::Path;
use std::time::Duration;

use cadencr_service::domain::agents::adapter::RuntimeSpawnConfig;
use cadencr_service::domain::agents::providers::provider_registry;
use serde_json::json;

/// A killed app-server closes its stdout before its exit is reaped, so the
/// stream broke first and the turn failed with a generic "transport failed"
/// error: never resumed. It must end as a process end, with the crash cause
/// its stderr gave.
#[tokio::test]
async fn an_app_server_killed_mid_turn_ends_the_stream_as_a_process_end() {
    let settings = tempfile::tempdir().unwrap();
    cadencr_service::domain::settings_store::init(settings.path().to_path_buf());
    codex_app_server_sdk_rs::set_binary_override(Some(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/fake_codex_conversation.py")
            .canonicalize()
            .unwrap(),
    ));
    let cwd = tempfile::tempdir().unwrap();
    let mut session = provider_registry()
        .adapter("codex_cli")
        .expect("Codex adapter")
        .spawn(
            json!("die"),
            RuntimeSpawnConfig {
                cwd: cwd.path().canonicalize().unwrap(),
                model: Some("qa-model".to_string()),
                ..RuntimeSpawnConfig::default()
            },
        )
        .await
        .expect("Codex spawn");
    let mut stream = session.take_message_rx();
    let error = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match stream.recv().await {
                Some(Ok(_)) => {}
                Some(Err(error)) => break error,
                None => panic!("the stream ended without reporting the death"),
            }
        }
    })
    .await
    .expect("the death is reported");
    assert!(error.is_process_end(), "{error:?}");
    let message = error.to_string();
    assert!(message.contains("signal 9"), "{message}");
    assert!(message.contains("FIXTURE_CRASH_CAUSE"), "{message}");
}
