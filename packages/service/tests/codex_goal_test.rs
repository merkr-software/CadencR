//! Codex goals through the real adapter and an app-server subprocess that
//! behaves like Codex 0.180 (`tests/fixtures/fake_codex_goal.py`). Own test
//! binary: the Codex binary override and `settings_store::init` are
//! process-wide.

use std::path::{Path, PathBuf};
use std::time::Duration;

use cadencr_service::domain::agents::adapter::{
    AgentRuntimeSession, GoalAction, GoalStatus, HistoryContext, RuntimeContentDelta, RuntimeError,
    RuntimeGoal, RuntimeMessageRx, RuntimeSpawnConfig, RuntimeStreamEvent,
};
use cadencr_service::domain::agents::providers::{provider_registry, ProviderAdapterHandle};
use cadencr_service::shared::app_paths;
use serde_json::{json, Value};

fn adapter() -> ProviderAdapterHandle {
    provider_registry()
        .adapter("codex_cli")
        .expect("Codex adapter")
}

/// Point the process at the fixture, once for every test of this binary, and
/// give the test a folder of its own.
fn fresh_cwd() -> (tempfile::TempDir, PathBuf) {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| {
        let data = tempfile::tempdir().unwrap().keep();
        app_paths::pin_roots(Some(&data)).unwrap();
        cadencr_service::domain::settings_store::init(app_paths::settings_dir().unwrap());
        codex_app_server_sdk_rs::set_binary_override(Some(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/fake_codex_goal.py")
                .canonicalize()
                .unwrap(),
        ));
    });
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().canonicalize().unwrap();
    (dir, cwd)
}

async fn spawn(
    cwd: &Path,
    prompt: &str,
    resume: Option<&str>,
) -> Result<(Box<dyn AgentRuntimeSession>, RuntimeMessageRx), RuntimeError> {
    let config = RuntimeSpawnConfig {
        cwd: cwd.to_path_buf(),
        model: Some("qa-model".to_string()),
        resume_session_id: resume.map(ToOwned::to_owned),
        ..RuntimeSpawnConfig::default()
    };
    let mut session = adapter().spawn(json!(prompt), config).await?;
    let stream = session.take_message_rx();
    Ok((session, stream))
}

/// The next goal the stream reports.
async fn next_goal(stream: &mut RuntimeMessageRx) -> Option<RuntimeGoal> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let event = stream.recv().await.expect("stream open").expect("no error");
            if let Some(goal) = event.goal_update() {
                return goal.cloned();
            }
        }
    })
    .await
    .expect("a goal update")
}

/// The turn and goal requests the app-server got, a goal change with its status.
fn requests(cwd: &Path) -> Vec<String> {
    std::fs::read_to_string(cwd.join("requests.log"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter_map(|request| {
            let method = request["method"].as_str().unwrap();
            let status = request["params"]["status"].as_str();
            (method.starts_with("turn/") || method.starts_with("thread/goal/")).then(|| {
                status.map_or_else(|| method.to_string(), |status| format!("{method} {status}"))
            })
        })
        .collect()
}

fn prompt_sent(cwd: &Path) -> String {
    let log = std::fs::read_to_string(cwd.join("requests.log")).unwrap();
    let turn = log
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .find(|request| request["method"] == "turn/start")
        .expect("a turn started");
    turn["params"]["input"][0]["text"]
        .as_str()
        .unwrap()
        .to_string()
}

/// Codex takes `/goal …` in a prompt as plain words: nothing was set.
#[tokio::test]
async fn a_goal_command_sets_the_goal_and_starts_one_turn_on_it() {
    let (_dir, cwd) = fresh_cwd();
    let (_session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();

    let goal = next_goal(&mut stream).await.expect("a goal");

    assert_eq!(goal.objective, "ship it");
    assert_eq!(goal.status, GoalStatus::Active, "never shown as paused");
    assert_eq!(prompt_sent(&cwd), "ship it");
    assert_eq!(
        requests(&cwd),
        [
            "thread/goal/set paused",
            "thread/goal/clear",
            "thread/goal/set paused",
            "turn/start",
            "thread/goal/set active"
        ]
    );
}

/// Told turn by turn, the user would hear three times that the agent finished.
#[tokio::test]
async fn the_turns_of_a_goal_end_once_with_it() {
    let (_dir, cwd) = fresh_cwd();
    std::fs::write(cwd.join("three-turns"), "").unwrap();
    let (_session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();

    let (mut status, mut said) = (None, String::new());
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let event = stream.recv().await.expect("stream open").expect("no error");
            if let Some(goal) = event.goal_update() {
                status = goal.map(|goal| goal.status);
            }
            if let Some(RuntimeStreamEvent::ContentBlockDelta {
                delta: RuntimeContentDelta::Text { text },
                ..
            }) = event.stream_event()
            {
                said.push_str(text);
            }
            if event.is_result() {
                break;
            }
        }
    })
    .await
    .expect("the turn ends");

    assert_eq!(status, Some(GoalStatus::Complete));
    // Texts that follow each other are read back end to end.
    assert_eq!(said, "Step 1.\n\nStep 2.\n\nStep 3.");
}

/// A Codex that dies must not take the end of its last turn with it either.
#[tokio::test]
async fn a_turn_no_other_follows_ends_though_its_goal_is_active() {
    for dies in [false, true] {
        let (_dir, cwd) = fresh_cwd();
        std::fs::write(cwd.join("one-turn"), "").unwrap();
        if dies {
            std::fs::write(cwd.join("dies"), "").unwrap();
        }
        let (_session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();

        let ended = async {
            while !stream
                .recv()
                .await
                .expect("open")
                .expect("no error")
                .is_result()
            {}
        };
        let ended = tokio::time::timeout(Duration::from_secs(10), ended).await;

        ended.expect("the turn ends");
        if dies {
            while stream.recv().await.expect("why it stopped").is_ok() {}
        }
    }
}

/// Left active, the goal would have Codex take the work up again by itself.
#[tokio::test]
async fn a_stop_and_a_sleep_pause_the_goal() {
    for asleep in [false, true] {
        let (_dir, cwd) = fresh_cwd();
        let (session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();
        next_goal(&mut stream).await.expect("a goal");
        let before = requests(&cwd).len();

        let stopped = if asleep {
            session.interrupt_before_sleep().await
        } else {
            session.interrupt().await
        };

        stopped.expect("stop");
        let goal = next_goal(&mut stream).await.expect("the goal is kept");
        assert_eq!(goal.status, GoalStatus::Paused);
        let sent = &requests(&cwd)[before..];
        assert_eq!(sent, ["thread/goal/set paused", "turn/interrupt"]);
    }
}

/// Send `/goal ship it` to a conversation at work, and stop it once Codex got
/// `request`, which it holds back until then.
async fn stop_at(
    cwd: &Path,
    held_back: &str,
    request: &str,
) -> (Result<(), RuntimeError>, RuntimeMessageRx) {
    let (session, stream) = spawn(cwd, "hello", None).await.unwrap();
    std::fs::write(cwd.join(held_back), "").unwrap();
    let stop = async {
        while requests(cwd).last().unwrap() != request {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        session.interrupt().await
    };
    let (prompted, stopped) = tokio::join!(session.stream_input(json!("/goal ship it")), stop);
    stopped.expect("stop");
    (prompted, stream)
}

/// The pause of the Stop reaches Codex first, and the activation undoes it.
#[tokio::test]
async fn a_stop_that_overtakes_the_activation_pauses_the_goal_and_ends_its_turn() {
    let (_dir, cwd) = fresh_cwd();

    let (prompted, mut stream) = stop_at(&cwd, "slow-active", "thread/goal/set active").await;

    prompted.expect("the prompt was taken");
    let mut goal = next_goal(&mut stream).await.expect("a goal");
    while goal.status == GoalStatus::Active {
        goal = next_goal(&mut stream).await.expect("the goal is kept");
    }
    assert_eq!(goal.status, GoalStatus::Paused);
    let stored = std::fs::read_to_string(cwd.join("goal.json")).unwrap();
    assert!(stored.contains(r#""status": "paused""#), "{stored}");
    let log = std::fs::read_to_string(cwd.join("requests.log")).unwrap();
    let interrupted: Vec<_> = log
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|request| request["method"] == "turn/interrupt")
        .map(|request| request["params"]["turnId"].clone())
        .collect();
    assert_eq!(interrupted, ["turn-1", "turn-2"]);
}

#[tokio::test]
async fn a_stop_while_the_goal_is_being_set_keeps_its_prompt_from_starting_a_turn() {
    let (_dir, cwd) = fresh_cwd();

    let (prompted, mut stream) = stop_at(&cwd, "slow-set", "thread/goal/set paused").await;

    assert!(
        matches!(prompted, Err(RuntimeError::InputWithdrawn(_))),
        "{prompted:?}"
    );
    let goal = next_goal(&mut stream).await.expect("the goal is kept");
    assert_eq!(goal.status, GoalStatus::Paused);
    let turns = requests(&cwd);
    let turns = turns.iter().filter(|request| *request == "turn/start");
    assert_eq!(turns.count(), 1, "only the first prompt's");
}

/// Reported as undelivered, the prompt would be sent and worked on twice.
#[tokio::test]
async fn a_goal_codex_does_not_activate_is_told_beside_the_delivered_prompt() {
    let (_dir, cwd) = fresh_cwd();
    std::fs::write(cwd.join("refuses-active"), "").unwrap();

    let (_session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();

    let told = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let event = stream.recv().await.expect("stream open").expect("no error");
            if let Some(error) = event.provider_error() {
                return error.message.to_string();
            }
        }
    });
    let told = told.await.expect("the refusal is told");
    assert!(told.contains("goals are disabled"), "{told}");
    let goal = next_goal(&mut stream).await.expect("the goal is kept");
    assert_eq!(goal.status, GoalStatus::Paused);
}

#[tokio::test]
async fn a_refused_goal_leaves_the_one_before() {
    let (_dir, cwd) = fresh_cwd();
    let (session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();
    next_goal(&mut stream).await.expect("a goal");

    let refused = session.stream_input(json!("/goal too long")).await;

    assert!(refused.unwrap_err().to_string().contains("too long"));
    let kept = next_goal(&mut stream).await.expect("still a goal");
    assert_eq!(
        (kept.objective.as_str(), kept.status),
        ("ship it", GoalStatus::Active)
    );
}

#[tokio::test]
async fn a_goal_changes_while_no_agent_runs_and_is_told_on_resume() {
    let (_dir, cwd) = fresh_cwd();
    let (mut session, mut stream) = spawn(&cwd, "/goal ship it", None).await.unwrap();
    next_goal(&mut stream).await.expect("a goal");
    session.close().await.unwrap();
    let conversation = HistoryContext {
        cwd: cwd.clone(),
        profile: None,
        runtime_session_id: "root-thread".into(),
    };
    let adapter = adapter();
    let goals = adapter.goals().expect("Codex has goals");

    let paused = goals
        .change_resting_goal(&conversation, GoalAction::Pause)
        .await
        .unwrap()
        .expect("still a goal");
    assert_eq!(paused.status, GoalStatus::Paused);

    let (_session, mut stream) = spawn(&cwd, "hello", Some("root-thread")).await.unwrap();
    let told = next_goal(&mut stream).await.expect("a goal");
    assert_eq!(told.status, GoalStatus::Paused);

    let stopped = goals
        .change_resting_goal(&conversation, GoalAction::Stop)
        .await
        .unwrap();
    assert_eq!(stopped, None);
    let refused = goals
        .change_resting_goal(&conversation, GoalAction::Pause)
        .await
        .unwrap_err();
    assert!(refused.to_string().contains("no goal exists"), "{refused}");
}

#[tokio::test]
async fn a_codex_without_goals_says_to_update_it() {
    let (_dir, cwd) = fresh_cwd();
    std::fs::write(cwd.join("no-goals"), "").unwrap();

    let Err(error) = spawn(&cwd, "/goal ship it", None).await else {
        panic!("the goal cannot be set");
    };

    assert!(
        error.to_string().contains("Update the Codex CLI"),
        "{error}"
    );
    assert!(
        !requests(&cwd).contains(&"turn/start".to_string()),
        "the words of a refused command must not run as a prompt"
    );
}
