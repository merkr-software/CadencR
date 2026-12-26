//! Remote launches from the composer and queue, including permanent refusals
//! and replay after an interruption. A calls B's remote listener with its node
//! token. Own binary because app paths and CLI overrides are process-wide.

mod common;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use axum::http::StatusCode;
use cadencr_service::api::build_api_routes;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mesh::launch_queue::deliver::deliver;
use cadencr_service::domain::mesh::launch_queue::model::{
    Delivery, EnqueueLaunchRequest, LaunchState, Requester,
};
use cadencr_service::domain::mesh::launch_queue::{enqueue, store};
use cadencr_service::domain::mesh::{pairing, view};
use cadencr_service::domain::projects::clone::CloneCaller;
use common::mesh::{exec, free_port, git, machine, post_to};
use common::mesh_follow::{isolate, IDENTITY};
use serde_json::{json, Value};

const FORGE: &str = "https://example.test/acme/app.git";

/// The process-wide roots (data, settings), the same for every test here.
fn process_root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| {
        let root = tempfile::tempdir().unwrap();
        isolate(root.path());
        root
    })
    .path()
}

/// A bare origin with `main`, and A's clone of it, whose origin reads as the
/// forge URL (a launch reads it from the folder) and fetches from the bare one.
fn repositories(root: &Path) -> PathBuf {
    let origin = root.join("origin.git");
    std::fs::create_dir(&origin).unwrap();
    git(&origin, &["init", "-q", "--bare"]);
    let url = origin.to_str().unwrap();
    git(root, &["clone", "-q", url, "a-repo"]);
    let a_repo = root.join("a-repo");
    git(&a_repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git(&a_repo, &["push", "-q", "origin", "HEAD:main"]);
    git(&a_repo, &["remote", "set-url", "origin", FORGE]);
    git(&a_repo, &["config", &format!("url.{url}.insteadOf"), FORGE]);
    a_repo
}

async fn conversations(b: &AppState) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM features")
        .fetch_one(&b.read_pool)
        .await
        .unwrap()
}

async fn register_project(state: &AppState, repo: &Path) {
    exec(
        state,
        "INSERT INTO projects (id, name, path, origin_url, origin_identity)
         VALUES (1, 'app', ?, ?, ?)",
        &[repo.to_str().unwrap(), FORGE, IDENTITY],
    )
    .await;
}

async fn paired(root: &Path) -> (AppState, AppState, String) {
    let a_repo = repositories(root);
    let a = machine(&root.join("a"), None).await;
    let b = machine(&root.join("b"), Some(free_port())).await;
    let code = pairing::mint_code(&b.mesh).await.unwrap();
    pairing::join(&a.mesh, &code.code).await.unwrap();
    let b_id = view::nodes(&b.mesh).await.unwrap()[0].id.clone();
    register_project(&a, &a_repo).await;
    (a, b, b_id)
}

async fn queue(a: &AppState, b_id: &str, uuid: &str, branch: Value) {
    let request: EnqueueLaunchRequest = serde_json::from_value(json!({
        "uuid": uuid, "target_node_id": b_id, "project_id": 1,
        "prompt": "Run the tests.", "branch": branch,
        "provider": "claude_code", "model": "haiku", "permission_mode": "default",
    }))
    .unwrap();
    let a_id = view::nodes(&a.mesh).await.unwrap()[0].id.clone();
    enqueue(&a.mesh, request, Requester::Node(a_id))
        .await
        .unwrap();
}

/// B commits its answer but A cannot record it or give the lease back.
/// Reopen A on the same queue after moving the target project out of reach.
#[tokio::test]
async fn an_interrupted_delivery_recovers_one_remote_session_after_restart() {
    process_root();
    let root = tempfile::tempdir().unwrap();
    let (a, b, b_id) = paired(root.path()).await;
    git(root.path(), &["clone", "-q", "a-repo", "b-repo"]);
    let b_repo = root.path().join("b-repo");
    git(&b_repo, &["remote", "set-url", "origin", FORGE]);
    register_project(&b, &b_repo).await;

    let uuid = "0b9f3c4e-7777-4aaa-8bbb-00000000a001";
    queue(&a, &b_id, uuid, json!({ "mode": "none" })).await;
    // A temporary trigger disappears with A's connection.
    exec(
        &a,
        "CREATE TEMP TRIGGER lose_answer BEFORE UPDATE OF state ON mesh_launch_queue
              WHEN OLD.state = 'delivering'
              BEGIN SELECT RAISE(FAIL, 'interrupted'); END",
        &[],
    )
    .await;
    let error = deliver(&a.mesh_context(), uuid).await.unwrap_err();
    assert!(
        error
            .to_string()
            .contains("the launch waits for its lease to run out"),
        "{error}"
    );
    let row = store::get(&a.read_pool, uuid).await.unwrap().unwrap();
    assert!(row.sent_at.is_some());
    assert_eq!(conversations(&b).await, 1);
    let session: String = sqlx::query_scalar("SELECT uuid FROM agent_sessions")
        .fetch_one(&b.read_pool)
        .await
        .unwrap();

    a.write_pool.close().await;
    a.read_pool.close().await;
    let a = machine(&root.path().join("a"), None).await;
    assert_eq!(
        store::requeue_interrupted(&a.write_pool).await.unwrap(),
        [uuid]
    );
    std::fs::rename(&b_repo, root.path().join("moved")).unwrap();
    let mut events = a.mesh.node.net().subscribe_queue();
    assert!(matches!(
        deliver(&a.mesh_context(), uuid).await.unwrap(),
        Delivery::Delivered { .. }
    ));
    assert_eq!(
        deliver(&a.mesh_context(), uuid).await.unwrap(),
        Delivery::NotClaimed
    );
    assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivering);
    assert_eq!(events.try_recv().unwrap().state, LaunchState::Delivered);
    assert!(events.is_empty());
    let row = store::get(&a.read_pool, uuid).await.unwrap().unwrap();
    assert_eq!(row.delivered_session_uuid, Some(session));
    assert_eq!(row.attempts, 2);
    assert_eq!(conversations(&b).await, 1);
    let sessions: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM agent_sessions")
        .fetch_one(&b.read_pool)
        .await
        .unwrap();
    assert_eq!(sessions, 1);
}

/// A project B knows whose folder is gone: every launch into it is refused
/// for good on its first delivery, whatever its branch, and B makes nothing.
#[tokio::test]
async fn a_launch_into_a_missing_project_folder_fails_once() {
    process_root();
    let root = tempfile::tempdir().unwrap();
    let (a, b, b_id) = paired(root.path()).await;
    register_project(&b, &root.path().join("b-moved-away")).await;

    let branches = [
        json!({ "mode": "none" }),
        json!({ "mode": "new_worktree", "base": null }),
        json!({ "mode": "new_worktree", "base": "main" }),
        json!({ "mode": "project_branch", "base": "main" }),
        json!({ "mode": "pushed_branch", "branch": "main" }),
        json!({ "mode": "on_branch", "branch": "main" }),
    ];
    for (index, branch) in branches.into_iter().enumerate() {
        let uuid = format!("0b9f3c4e-7777-4aaa-8bbb-00000000b00{index}");
        queue(&a, &b_id, &uuid, branch.clone()).await;
        let delivery = deliver(&a.mesh_context(), &uuid).await.unwrap();
        let Delivery::Failed(error) = delivery else {
            panic!("{branch}: {delivery:?}");
        };
        let details = error.details.unwrap_or_default();
        assert_eq!(
            error.code, "MESH_PEER_REFUSED",
            "{branch}: {}",
            error.message
        );
        assert_eq!(details["code"], "MESH_PROJECT_FOLDER_MISSING", "{branch}");
        assert_eq!(details["status"], 409, "{branch}");
        let row = store::get(&a.read_pool, &uuid).await.unwrap().unwrap();
        assert_eq!(row.attempts, 1, "{branch}");
        assert_eq!(row.next_attempt_at, None, "{branch}: no retry");
        assert_eq!(conversations(&b).await, 0, "{branch}: nothing on B");
    }
}

/// `POST /api/features` on `b`, as another machine's composer sends it.
async fn create(b: &AppState, body: Value) -> (StatusCode, Value) {
    post_to(
        build_api_routes(b, CloneCaller::Local),
        b,
        "/api/features",
        body,
    )
    .await
}

fn composer_launch(key: &str, launch_branch: Value) -> Value {
    let mut body = json!({
        "project_id": 5, "type": "ws-session", "launch_key": key,
        "launch_branch": launch_branch,
    });
    if launch_branch["kind"] == "branch_worktree" {
        body["worktree_mode"] = json!("reuse");
        body["reuse_branch"] = json!("feat/x");
    }
    body
}

/// A conversation another machine's composer starts here is checked as a
/// queued launch is: what its first prompt cannot make is refused, typed,
/// before the conversation, its launch key or any worktree exists; what it
/// can make is created.
#[tokio::test]
async fn a_composer_launch_that_cannot_be_made_here_leaves_nothing() {
    process_root();
    let root = tempfile::tempdir().unwrap();
    let repo = root.path().join("b-repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git(&repo, &["branch", "feat/x"]);
    let b = machine(&root.path().join("b"), None).await;
    let path = repo.to_str().unwrap();
    exec(
        &b,
        "INSERT INTO projects (id, name, path) VALUES (5, 'app', ?)",
        &[path],
    )
    .await;
    let worktrees = git(&repo, &["worktree", "list", "--porcelain"]);

    git(&repo, &["switch", "-q", "feat/x"]);
    let refusals = [
        (
            json!({ "kind": "new_worktree", "base": "gone" }),
            "MESH_BASE_UNRESOLVED",
        ),
        (
            json!({ "kind": "project_branch", "base": "gone" }),
            "MESH_BASE_UNRESOLVED",
        ),
        (
            json!({ "kind": "branch_worktree" }),
            "MESH_BRANCH_CHECKED_OUT",
        ),
    ];
    for (index, (launch_branch, code)) in refusals.into_iter().enumerate() {
        let key = format!("0b9f3c4e-6666-4aaa-8bbb-00000000c00{index}");
        let (status, refused) = create(&b, composer_launch(&key, launch_branch.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT, "{launch_branch}: {refused}");
        assert_eq!(refused["code"], code, "{launch_branch}: {refused}");
        assert_eq!(
            conversations(&b).await,
            0,
            "{launch_branch}: no conversation"
        );
        let keys: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM feature_launch_keys")
            .fetch_one(&b.read_pool)
            .await
            .unwrap();
        assert_eq!(keys, 0, "{launch_branch}: the key made nothing");
    }
    git(&repo, &["switch", "-q", "main"]);
    assert_eq!(git(&repo, &["worktree", "list", "--porcelain"]), worktrees);

    // The control launch: a base B has makes the conversation.
    let fork = json!({ "kind": "new_worktree", "base": "feat/x" });
    let key = "0b9f3c4e-6666-4aaa-8bbb-00000000c0ff";
    let (status, created) = create(&b, composer_launch(key, fork)).await;
    assert_eq!(status, StatusCode::OK, "{created}");
    assert_eq!(conversations(&b).await, 1);
}

async fn launch_keys(b: &AppState) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM feature_launch_keys")
        .fetch_one(&b.read_pool)
        .await
        .unwrap()
}

/// A composer launch into a project whose folder is gone here is refused
/// typed, whatever it would make, the reuse branch's own check included.
#[tokio::test]
async fn a_composer_launch_into_a_missing_project_folder_is_refused() {
    process_root();
    let root = tempfile::tempdir().unwrap();
    let b = machine(&root.path().join("b"), None).await;
    let gone = root.path().join("b-moved-away");
    let gone = gone.to_str().unwrap();
    exec(
        &b,
        "INSERT INTO projects (id, name, path) VALUES (5, 'app', ?)",
        &[gone],
    )
    .await;
    let launches = [
        json!({ "kind": "project_folder" }),
        json!({ "kind": "project_branch", "base": "main" }),
        json!({ "kind": "new_worktree" }),
        json!({ "kind": "branch_worktree" }),
    ];
    for (index, launch_branch) in launches.into_iter().enumerate() {
        let key = format!("0b9f3c4e-5555-4aaa-8bbb-00000000d00{index}");
        let (status, refused) = create(&b, composer_launch(&key, launch_branch.clone())).await;
        assert_eq!(status, StatusCode::CONFLICT, "{launch_branch}: {refused}");
        assert_eq!(
            refused["code"], "MESH_PROJECT_FOLDER_MISSING",
            "{launch_branch}"
        );
        assert_eq!(conversations(&b).await, 0, "{launch_branch}");
        assert_eq!(launch_keys(&b).await, 0, "{launch_branch}");
    }
}

/// A repeat of a composer launch whose answer was lost gets the conversation
/// its key made, even once its base no longer resolves here.
#[tokio::test]
async fn a_repeated_composer_launch_answers_what_its_key_made() {
    process_root();
    let root = tempfile::tempdir().unwrap();
    let repo = root.path().join("b-repo");
    std::fs::create_dir(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    git(&repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git(&repo, &["branch", "feat/x"]);
    let b = machine(&root.path().join("b"), None).await;
    exec(
        &b,
        "INSERT INTO projects (id, name, path) VALUES (5, 'app', ?)",
        &[repo.to_str().unwrap()],
    )
    .await;
    let key = "0b9f3c4e-4444-4aaa-8bbb-00000000e000";
    let fork = json!({ "kind": "new_worktree", "base": "feat/x" });
    let (status, first) = create(&b, composer_launch(key, fork.clone())).await;
    assert_eq!(status, StatusCode::OK, "{first}");

    git(&repo, &["branch", "-q", "-D", "feat/x"]);
    let (status, again) = create(&b, composer_launch(key, fork)).await;
    assert_eq!(status, StatusCode::OK, "{again}");
    assert_eq!(again["id"], first["id"]);
    assert_eq!(conversations(&b).await, 1);
}
