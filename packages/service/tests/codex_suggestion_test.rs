//! The next message Codex suggests, through the real adapter and an app-server
//! subprocess that behaves like Codex 0.180
//! (`tests/fixtures/fake_codex_suggestion.py`). Own test binary: the Codex
//! binary override and `settings_store::init` are process-wide.

use std::path::{Path, PathBuf};
use std::time::Duration;

use cadencr_service::domain::agents::adapter::{
    AgentRuntimeSession, RuntimeMessageRx, RuntimePermissionMode, RuntimeSpawnConfig,
};
use cadencr_service::domain::agents::providers::provider_registry;
use cadencr_service::shared::app_paths;
use serde_json::{json, Value};

/// Point the process at the fixture, once for every test of this binary, and
/// give the test a folder of its own, holding `files`.
fn fresh_cwd(files: &[(&str, &str)]) -> (tempfile::TempDir, PathBuf) {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let data = tempfile::tempdir().unwrap().keep();
        app_paths::pin_roots(Some(&data)).unwrap();
        cadencr_service::domain::settings_store::init(app_paths::settings_dir().unwrap());
        codex_app_server_sdk_rs::set_binary_override(Some(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/fake_codex_suggestion.py")
                .canonicalize()
                .unwrap(),
        ));
    });
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    for (name, content) in files {
        std::fs::write(cwd.join(name), content).unwrap();
    }
    (dir, cwd)
}

fn wanted(cwd: &Path) -> RuntimeSpawnConfig {
    RuntimeSpawnConfig {
        cwd: cwd.to_path_buf(),
        model: Some("qa-model".to_string()),
        prompt_suggestions: true,
        ..RuntimeSpawnConfig::default()
    }
}

async fn spawn(
    prompt: &str,
    config: RuntimeSpawnConfig,
) -> (Box<dyn AgentRuntimeSession>, RuntimeMessageRx) {
    let codex = provider_registry()
        .adapter("codex_cli")
        .expect("Codex adapter");
    let mut session = codex.spawn(json!(prompt), config).await.expect("spawn");
    let stream = session.take_message_rx();
    (session, stream)
}

/// What the stream tells of turns and suggestions, until it is quiet for
/// longer than a suggestion takes to be asked for.
async fn told(stream: &mut RuntimeMessageRx) -> Vec<String> {
    let mut told = Vec::new();
    while let Ok(Some(event)) =
        tokio::time::timeout(Duration::from_millis(1300), stream.recv()).await
    {
        let event = event.expect("no error");
        if event.is_result() {
            told.push("turn ended".to_string());
        }
        if let Some(text) = event.prompt_suggestion() {
            told.push(text.to_string());
        }
    }
    told
}

async fn turn_end(stream: &mut RuntimeMessageRx) {
    let ended = async {
        while !stream
            .recv()
            .await
            .expect("open")
            .expect("no error")
            .is_result()
        {}
    };
    tokio::time::timeout(Duration::from_secs(3), ended)
        .await
        .expect("the turn ends");
}

fn requests(cwd: &Path) -> Vec<Value> {
    std::fs::read_to_string(cwd.join("requests.log"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

/// The turns and samples asked for, in order.
fn asked(cwd: &Path) -> Vec<String> {
    requests(cwd)
        .iter()
        .map(|request| request["method"].as_str().unwrap().to_string())
        .filter(|method| {
            method.starts_with("thread/sample")
                || method.starts_with("turn/")
                || method == "thread/compact/start"
        })
        .collect()
}

#[tokio::test]
async fn each_finished_turn_is_followed_by_its_suggestion() {
    let (_dir, cwd) = fresh_cwd(&[]);
    let (session, mut stream) = spawn("hello", wanted(&cwd)).await;

    assert_eq!(session.prompt_suggestions(), Some(true));
    assert_eq!(told(&mut stream).await, ["turn ended", "next after 1"]);
    session.stream_input(json!("go on")).await.unwrap();
    assert_eq!(told(&mut stream).await, ["turn ended", "next after 2"]);

    let requests = requests(&cwd);
    let sample = requests
        .iter()
        .find(|request| request["method"] == "thread/sample")
        .unwrap();
    assert_eq!(sample["params"]["threadId"], "root-thread");
    assert_eq!(sample["params"]["expectedTurnId"], "turn-1");
    assert_eq!(sample["params"]["disableMcp"], true);
    assert_eq!(sample["params"]["interruptOnCancel"], true);
}

/// Each costs a request: none leaves unless the user can get something of it.
#[tokio::test]
async fn nothing_is_asked_when_no_suggestion_can_follow() {
    let off = |cwd: &Path| RuntimeSpawnConfig {
        prompt_suggestions: false,
        ..wanted(cwd)
    };
    let planning = |cwd: &Path| RuntimeSpawnConfig {
        permission_mode: Some(RuntimePermissionMode::Plan),
        ..wanted(cwd)
    };
    type Config<'a> = &'a dyn Fn(&Path) -> RuntimeSpawnConfig;
    let cases: [(Config, Option<&str>, Option<bool>); 3] = [
        (&off, None, Some(false)),
        (&planning, None, Some(true)),
        (&wanted, Some("amazon-bedrock"), None),
    ];
    for (config, provider, suggests) in cases {
        let files: Vec<_> = provider
            .map(|name| ("provider", name))
            .into_iter()
            .collect();
        let (_dir, cwd) = fresh_cwd(&files);
        let (session, mut stream) = spawn("hello", config(&cwd)).await;

        assert_eq!(session.prompt_suggestions(), suggests);
        assert_eq!(told(&mut stream).await, ["turn ended"]);
        assert_eq!(asked(&cwd), ["turn/start"]);
    }
}

#[tokio::test]
async fn a_codex_too_old_just_suggests_nothing() {
    let (_dir, cwd) = fresh_cwd(&[("old", "")]);
    let (session, mut stream) = spawn("hello", wanted(&cwd)).await;

    assert_eq!(told(&mut stream).await, ["turn ended"]);
    session.stream_input(json!("go on")).await.unwrap();
    assert_eq!(told(&mut stream).await, ["turn ended"]);
}

#[tokio::test]
async fn a_stopped_turn_is_not_followed_by_a_suggestion() {
    let (_dir, cwd) = fresh_cwd(&[]);
    let (session, mut stream) = spawn("work", wanted(&cwd)).await;

    session.interrupt().await.expect("stop");

    told(&mut stream).await;
    assert_eq!(asked(&cwd), ["turn/start", "turn/interrupt"]);
}

/// A queued message leaves, or an agent nobody looks at is closed, right after
/// the turn: neither pays for a suggestion.
#[tokio::test]
async fn nothing_is_asked_when_the_conversation_moves_on_at_once() {
    let (_dir, cwd) = fresh_cwd(&[]);
    let (mut session, mut stream) = spawn("hello", wanted(&cwd)).await;
    turn_end(&mut stream).await;

    session.stream_input(json!("queued")).await.unwrap();
    assert_eq!(told(&mut stream).await, ["turn ended", "next after 2"]);
    session.stream_input(json!("last")).await.unwrap();
    turn_end(&mut stream).await;
    session.close().await.unwrap();

    let ended = async { while stream.recv().await.is_some() {} };
    tokio::time::timeout(Duration::from_millis(500), ended)
        .await
        .expect("the suggestion does not hold the stream open");
    let turn = "turn/start";
    assert_eq!(asked(&cwd), [turn, turn, "thread/sample", turn]);
}

/// Its turn is over for Codex, not for the user: the agent still works.
#[tokio::test]
async fn nothing_is_asked_while_a_sub_agent_works() {
    let (_dir, cwd) = fresh_cwd(&[]);
    let (_session, mut stream) = spawn("delegate", wanted(&cwd)).await;

    assert_eq!(told(&mut stream).await, Vec::<String>::new());
    assert_eq!(asked(&cwd), ["turn/start"]);
}

/// The user sends another message, or compacts, before the suggestion came:
/// it is canceled first, and never told.
#[tokio::test]
async fn a_suggestion_on_its_way_is_canceled_by_what_comes_next() {
    let (_dir, cwd) = fresh_cwd(&[("slow", "")]);
    let (session, mut stream) = spawn("hello", wanted(&cwd)).await;
    assert_eq!(told(&mut stream).await, ["turn ended"]);

    session.stream_input(json!("go on")).await.unwrap();
    assert_eq!(told(&mut stream).await, ["turn ended"]);
    session.compact().await.unwrap();

    assert_eq!(told(&mut stream).await, Vec::<String>::new());
    let expected = [
        "turn/start",
        "thread/sample",
        "thread/sample/cancel",
        "turn/start",
        "thread/sample",
        "thread/sample/cancel",
        "thread/compact/start",
    ];
    assert_eq!(asked(&cwd), expected);
    let requests = requests(&cwd);
    let ids = |method: &str, id: fn(&Value) -> Value| {
        let of_method = requests
            .iter()
            .filter(|request| request["method"] == method);
        of_method.map(id).collect::<Vec<_>>()
    };
    assert_eq!(
        ids("thread/sample/cancel", |request| request["params"]
            ["requestId"]
            .clone()),
        ids("thread/sample", |request| request["id"].clone())
    );
}

#[tokio::test]
async fn closing_the_session_cancels_the_suggestion_and_ends_the_stream() {
    let (_dir, cwd) = fresh_cwd(&[("slow", "")]);
    let (mut session, mut stream) = spawn("hello", wanted(&cwd)).await;
    assert_eq!(told(&mut stream).await, ["turn ended"]);

    session.close().await.unwrap();

    let ended = async { while stream.recv().await.is_some() {} };
    tokio::time::timeout(Duration::from_secs(5), ended)
        .await
        .expect("the stream ends");
    assert_eq!(asked(&cwd).last().unwrap(), "thread/sample/cancel");
}
