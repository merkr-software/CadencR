//! Conversations another machine's composer starts on machine B (`POST
//! /api/features` with `launch_branch`) that B refuses before making
//! anything. Own test binary: the app paths, agent CLI overrides and
//! `settings_store::init` are process-wide, and no real agent may start.

mod common;

use std::path::Path;
use std::sync::OnceLock;

use axum::http::StatusCode;
use cadencr_service::api::build_api_routes;
use cadencr_service::app_state::AppState;
use common::mesh::{exec, git, machine, post_to};
use common::mesh_follow::isolate;
use serde_json::{json, Value};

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

async fn conversations(b: &AppState) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM features")
        .fetch_one(&b.read_pool)
        .await
        .unwrap()
}

/// `POST /api/features` on `b`, as another machine's composer sends it.
async fn create(b: &AppState, body: Value) -> (StatusCode, Value) {
    post_to(build_api_routes(), b, "/api/features", body).await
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
