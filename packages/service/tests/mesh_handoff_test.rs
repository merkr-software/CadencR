//! A conversation handed from machine A to machine B of the mesh, both in
//! this process: A calls B's remote listener with its node token. Covers the
//! spawn on the pushed branch, the link kept on A, reading the session on B
//! from A, and the typed failures (unknown machine, branch not pushed, a
//! project B has to clone and cannot).
//! Own test binary: the agent CLI overrides and `settings_store::init` are
//! process-wide, and the brief's delivery must never start a real agent.

mod common;

use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use cadencr_service::app_state::AppState;
use cadencr_service::domain::mesh::peer_api::PeerApi;
use cadencr_service::domain::mesh::session_wire::SPAWN_PATH;
use cadencr_service::domain::mesh::{pairing, view};
use cadencr_service::shared::worktree_paths::{default_worktrees_root, worktree_path_under};
use common::mesh::{exec, free_port, git, machine, post};
use serde_json::{json, Value};

const IDENTITY: &str = "example.test/acme/app";

/// A bare origin, A's clone with `feat/x` pushed (its sha), and B's clone.
fn repositories(root: &Path) -> (PathBuf, PathBuf, PathBuf, String) {
    let origin = root.join("origin.git");
    std::fs::create_dir(&origin).unwrap();
    git(&origin, &["init", "-q", "--bare"]);
    let url = origin.to_str().unwrap();
    git(root, &["clone", "-q", url, "a-repo"]);
    let a_repo = root.join("a-repo");
    git(&a_repo, &["commit", "-q", "--allow-empty", "-m", "init"]);
    git(&a_repo, &["push", "-q", "origin", "HEAD:main"]);
    git(&a_repo, &["switch", "-q", "-c", "feat/x"]);
    git(&a_repo, &["commit", "-q", "--allow-empty", "-m", "work"]);
    git(&a_repo, &["push", "-q", "-u", "origin", "feat/x"]);
    let sha = git(&a_repo, &["rev-parse", "HEAD"]);
    git(root, &["clone", "-q", url, "b-repo"]);
    // Both origins read as the forge URL (a launch reads A's from its folder)
    // and fetch from the bare repository.
    let b_repo = root.join("b-repo");
    let forge = "https://example.test/acme/app.git";
    for repo in [&a_repo, &b_repo] {
        git(repo, &["remote", "set-url", "origin", forge]);
        git(repo, &["config", &format!("url.{url}.insteadOf"), forge]);
    }
    (origin, a_repo, b_repo, sha)
}

fn spawn_body(node: &str, project_id: i64, branch: Value) -> Value {
    json!({
        "source_feature_id": 10, "source_session_id": 100,
        "target_project_id": project_id, "node": node,
        "title": "Continue on B", "initial_message": "# Handoff brief\nRun the tests.",
        "branch": branch, "provider": "claude_code", "model": "opus",
        "permission_mode": "default",
    })
}

#[tokio::test]
async fn a_conversation_moves_to_another_machine_on_its_pushed_branch() {
    let root = tempfile::tempdir().unwrap();
    cadencr_service::shared::app_paths::pin_roots(Some(root.path())).unwrap();
    cadencr_service::domain::settings_store::init(root.path().join("settings"));
    claude_agent_sdk_rs::set_binary_override(Some(root.path().join("no-claude")));
    opencode_sdk_rs::set_binary_override(Some(root.path().join("no-opencode")));
    let (origin, a_repo, b_repo, pushed) = repositories(root.path());

    let a = machine(&root.path().join("a"), None).await;
    let b = machine(&root.path().join("b"), Some(free_port())).await;
    let code = pairing::mint_code(&b.mesh).await.unwrap();
    pairing::join(&a.mesh, &code.code).await.unwrap();
    let b_id = view::nodes(&b.mesh).await.unwrap()[0].id.clone();

    let a_path = a_repo.to_str().unwrap();
    exec(&a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (1, 'app', ?, 'https://example.test/acme/app.git', ?)", &[a_path, IDENTITY]).await;
    exec(&a, "INSERT INTO features (id, project_id, title, status, type) VALUES (10, 1, 'Work', 'active', 'ws-session')", &[]).await;
    exec(&a, "INSERT INTO agent_sessions (id, feature_id, agent_type, status) VALUES (100, 10, 'session', 'running')", &[]).await;
    exec(&b, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (5, 'app', ?, 'https://example.test/acme/app.git', ?)", &[b_repo.to_str().unwrap(), IDENTITY]).await;

    // Handed over on the pushed branch: B fetched it and runs the session.
    let branch = json!({ "mode": "pushed_branch", "reuse_branch": "feat/x" });
    let (status, spawned) = post(
        &a,
        "/internal/mcp/project/spawn-session",
        spawn_body(&b_id, 1, branch),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{spawned}");
    assert_eq!(spawned["node_id"], b_id.as_str());
    // Gates are followed by default, as for a local spawn (see mesh_follow_test).
    assert_eq!(spawned["followed"], true);
    assert_eq!(spawned["project"]["id"], 5);
    assert_eq!(spawned["project"]["cloned"], false);
    assert_eq!(spawned["branch"], "feat/x");
    let uuid = spawned["session_uuid"].as_str().unwrap().to_string();
    assert_eq!(git(&b_repo, &["rev-parse", "feat/x"]), pushed);
    let on_b: (String, String) = sqlx::query_as(
        "SELECT f.title, fs.value FROM agent_sessions s JOIN features f ON f.id = s.feature_id
         JOIN feature_settings fs ON fs.feature_id = f.id AND fs.key = 'worktree_reuse_branch'
         WHERE s.uuid = ?",
    )
    .bind(&uuid)
    .fetch_one(&b.read_pool)
    .await
    .unwrap();
    assert_eq!(on_b, ("Continue on B".into(), "feat/x".into()));
    // The client opens it on B by the conversation's own uuid.
    let conversation: String = sqlx::query_scalar(
        "SELECT f.uuid FROM features f JOIN agent_sessions s ON s.feature_id = f.id WHERE s.uuid = ?",
    )
    .bind(&uuid)
    .fetch_one(&b.read_pool)
    .await
    .unwrap();
    assert_eq!(spawned["conversation_uuid"], conversation.as_str());

    // A keeps the link, by machine and uuid; a handoff link joins it.
    let link = json!({
        "source_feature_id": 10, "source_session_id": 100, "node": b_id,
        "target_session_uuid": uuid, "link_type": "handoff", "note": "cadencr:handoff",
    });
    let (status, linked) = post(&a, "/internal/mcp/project/link-remote-session", link).await;
    assert_eq!(status, StatusCode::OK, "{linked}");
    let links: Vec<String> = sqlx::query_scalar(
        "SELECT link_type FROM agent_session_remote_links
         WHERE source_session_id = 100 AND target_node_id = ? AND target_session_uuid = ?
         ORDER BY link_type",
    )
    .bind(&b_id)
    .bind(&uuid)
    .fetch_all(&a.read_pool)
    .await
    .unwrap();
    assert_eq!(links, ["handoff", "spawned"]);

    // A reads the session on B through B's `sessions.read` route.
    let read = json!({ "source_session_id": 100, "node": b_id, "session_uuid": uuid, "args": {} });
    let (status, transcript) = post(&a, "/internal/mcp/project/read-peer-session", read).await;
    assert_eq!(status, StatusCode::OK, "{transcript}");
    assert_eq!(transcript["machine"]["id"], b_id.as_str());
    assert_eq!(transcript["session"]["uuid"], uuid.as_str());
    let first = transcript["messages"][0]["content"].as_str().unwrap();
    assert!(first.contains("Handoff brief"), "{transcript}");

    assert_new_worktree_from_a_checked_out_base(&a, &b_id, &a_repo, &b_repo).await;
    assert_typed_failures(&a, &b_id, &origin).await;
    assert_launch_preflight(&a, &b, &b_id, &b_repo).await;
    assert_launch_into_a_linked_folder(&a, &b_id, &a_repo).await;
}

/// A new worktree forked from the pushed `main`, which B has checked out in
/// its project folder, behind and with a commit of its own: B forks a new
/// branch from the pushed commit and leaves its `main` where it was.
async fn assert_new_worktree_from_a_checked_out_base(
    a: &AppState,
    b_id: &str,
    a_repo: &Path,
    b_repo: &Path,
) {
    git(b_repo, &["switch", "-q", "main"]);
    git(b_repo, &["commit", "-q", "--allow-empty", "-m", "b only"]);
    let b_main = git(b_repo, &["rev-parse", "HEAD"]);
    git(a_repo, &["switch", "-q", "main"]);
    git(a_repo, &["commit", "-q", "--allow-empty", "-m", "a main"]);
    git(a_repo, &["push", "-q", "origin", "HEAD:main"]);
    let pushed_main = git(a_repo, &["rev-parse", "HEAD"]);

    let branch = json!({ "mode": "new_worktree", "base": "main" });
    let (status, spawned) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 1, branch),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{spawned}");
    let new_branch = spawned["branch"].as_str().unwrap();
    assert!(new_branch.starts_with("feature/"), "{spawned}");
    let worktree = PathBuf::from(spawned["worktreePath"].as_str().unwrap());
    wait_for_worktree(&worktree).await;
    assert_eq!(git(&worktree, &["rev-parse", "HEAD"]), pushed_main);
    assert_eq!(
        git(&worktree, &["rev-parse", "--abbrev-ref", "HEAD"]),
        new_branch
    );
    assert_eq!(git(b_repo, &["rev-parse", "HEAD"]), b_main);
    assert_eq!(git(b_repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
}

/// Unknown machine, branch never pushed, a follow that cannot cross, a read
/// of this machine by uuid, and a project B lacks and may not clone from a
/// local path: each comes back with its code.
async fn assert_typed_failures(a: &AppState, b_id: &str, origin: &Path) {
    let unknown = "0b9f3c4e-9999-4aaa-8bbb-000000000009";
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(unknown, 1, json!({ "mode": "none" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(error["code"], "MESH_UNKNOWN_MACHINE");
    assert!(error["error"].as_str().unwrap().contains(b_id), "{error}");

    let branch = json!({ "mode": "pushed_branch", "reuse_branch": "never-pushed" });
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 1, branch),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(error["code"], "MESH_PEER_REFUSED");
    assert_eq!(
        error["details"]["code"], "MESH_BRANCH_NOT_FETCHED",
        "{error}"
    );

    // What only this machine can do is refused before B is called.
    let mut follow = spawn_body(b_id, 1, json!({ "mode": "none" }));
    follow["follow"] = json!({ "merge": true });
    let (status, error) = post(a, "/internal/mcp/project/spawn-session", follow).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert!(error["error"].as_str().unwrap().contains("follow.merge"));

    // This machine's own sessions are read by id, inside the project scope.
    let self_id: String = sqlx::query_scalar("SELECT id FROM mesh_nodes WHERE is_self = 1")
        .fetch_one(&a.read_pool)
        .await
        .unwrap();
    let read = json!({
        "source_session_id": 100, "node": self_id,
        "session_uuid": "0b9f3c4e-9999-4aaa-8bbb-000000000001", "args": {},
    });
    let (status, error) = post(a, "/internal/mcp/project/read-peer-session", read).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{error}");
    assert_eq!(error["code"], "MESH_NODE_IS_SELF");

    let same = json!({ "mode": "reuse_worktree", "reuse_branch": "feat/x" });
    let (_, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 1, same),
    )
    .await;
    assert_eq!(error["code"], "MESH_SAME_WORKTREE_IMPOSSIBLE");

    exec(a, "INSERT INTO projects (id, name, path, origin_url, origin_identity) VALUES (2, 'other', '/tmp/other', ?, 'example.test/acme/other')", &[origin.to_str().unwrap()]).await;
    let (status, error) = post(
        a,
        "/internal/mcp/project/spawn-session",
        spawn_body(b_id, 2, json!({ "mode": "none" })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY);
    assert_eq!(
        error["details"]["code"], "CLONE_LOCAL_SOURCE_FORBIDDEN",
        "{error}"
    );
}

/// The brief's delivery provisions the worktree, maybe after the answer.
async fn wait_for_worktree(worktree: &Path) {
    for _ in 0..200 {
        if worktree.join(".git").exists() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("no worktree in {} after 20 s", worktree.display());
}

/// A launch A queued for B, as A's queue delivers it.
fn launch(key: &str, branch: Value) -> Value {
    json!({
        "project_id": 5, "title": "Launch on B", "initial_message": "Run the tests.",
        "branch": branch, "provider": "claude_code", "model": "opus",
        "permission_mode": "default", "idempotency_key": key,
    })
}

/// Deliver `launch` to B: its answer, or the refusal A reports.
async fn deliver(a: &AppState, b_id: &str, launch: &Value) -> Result<Value, String> {
    let peer = PeerApi::connect(&a.mesh, b_id).await.unwrap();
    let timeout = Some(std::time::Duration::from_secs(60));
    let answer = peer.post::<_, Value>(SPAWN_PATH, launch, timeout).await;
    answer.map_err(|error| error.to_string())
}

async fn conversations(b: &AppState) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM features")
        .fetch_one(&b.read_pool)
        .await
        .unwrap()
}

/// B's own checks run inside `prepare`, on the launch's real route: what
/// they refuse comes back typed, creates no conversation on B and frees the
/// launch's key; what git would take is delivered.
async fn assert_launch_preflight(a: &AppState, b: &AppState, b_id: &str, b_repo: &Path) {
    let before = conversations(b).await;
    let key = "0b9f3c4e-9999-4aaa-8bbb-00000000a001";
    let unresolved = launch(key, json!({ "mode": "project_branch", "base": "gone" }));
    let refused = deliver(a, b_id, &unresolved).await.unwrap_err();
    assert!(refused.contains("MESH_BASE_UNRESOLVED"), "{refused}");
    assert_eq!(conversations(b).await, before, "no conversation on B");
    let mut lookup = launch(key, json!({ "mode": "none" }));
    lookup["lookup"] = json!(true);
    let unknown = deliver(a, b_id, &lookup).await.unwrap_err();
    assert!(unknown.contains("MESH_SPAWN_KEY_UNKNOWN"), "{unknown}");

    // A packed branch differing only in case never stands for `origin/main`;
    // a loose one does where the file system ignores case.
    // `core.ignorecase` set, as on macOS: it decides nothing either way.
    let new = json!({ "mode": "new_worktree", "base": "main" });
    git(b_repo, &["config", "core.ignorecase", "true"]);
    git(b_repo, &["branch", "Origin/main", "main"]);
    let folds = b_repo.join(".git/refs/heads/origin").exists();
    let loose = deliver(
        a,
        b_id,
        &launch("0b9f3c4e-9999-4aaa-8bbb-00000000a002", new.clone()),
    )
    .await;
    match folds {
        true => assert!(loose.unwrap_err().contains("MESH_BRANCH_AMBIGUOUS")),
        false => assert!(loose.is_ok(), "{loose:?}"),
    }
    git(b_repo, &["pack-refs", "--all"]);
    let packed = deliver(
        a,
        b_id,
        &launch("0b9f3c4e-9999-4aaa-8bbb-00000000a003", new),
    )
    .await;
    assert!(packed.is_ok(), "{packed:?}");
    git(b_repo, &["branch", "-D", "Origin/main"]);

    // A peer spawn requesting bypassPermissions is refused before creating a
    // conversation when the target machine/project has not opted into bypass.
    let before = conversations(b).await;
    let mut bypass = launch(
        "0b9f3c4e-9999-4aaa-8bbb-00000000a006",
        json!({ "mode": "none" }),
    );
    bypass["permission_mode"] = json!("bypassPermissions");
    let refused = deliver(a, b_id, &bypass).await.unwrap_err();
    assert!(refused.contains("BYPASS_PERMISSIONS_DISABLED"), "{refused}");
    assert_eq!(conversations(b).await, before, "no conversation on B");

    // The control launch: a base B has is delivered.
    let before = conversations(b).await;
    let main = launch(
        "0b9f3c4e-9999-4aaa-8bbb-00000000a004",
        json!({ "mode": "project_branch", "base": "main" }),
    );
    let delivered = deliver(a, b_id, &main).await.unwrap();
    assert!(delivered["session_uuid"].is_string(), "{delivered}");
    assert_eq!(conversations(b).await, before + 1);
    // Its first prompt forks the branch in B's project folder.
    for _ in 0..200 {
        if git(b_repo, &["rev-parse", "--abbrev-ref", "HEAD"]) != "main" {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("no branch forked from main in {}", b_repo.display());
}

/// `git worktree add` takes a symbolic link to an empty folder where the
/// worktree goes: B delivers the launch and the worktree lands through it.
#[cfg(unix)]
async fn assert_launch_into_a_linked_folder(a: &AppState, b_id: &str, a_repo: &Path) {
    git(a_repo, &["switch", "-q", "-c", "feat/linked"]);
    git(a_repo, &["commit", "-q", "--allow-empty", "-m", "linked"]);
    git(a_repo, &["push", "-q", "-u", "origin", "feat/linked"]);
    let root = default_worktrees_root().unwrap();
    let folder = worktree_path_under(&root, "app", "feat/linked")
        .await
        .unwrap();
    std::fs::create_dir_all(folder.parent().unwrap()).unwrap();
    let elsewhere = root.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, &folder).unwrap();

    let pushed = json!({ "mode": "pushed_branch", "branch": "feat/linked" });
    let key = "0b9f3c4e-9999-4aaa-8bbb-00000000a005";
    let delivered = deliver(a, b_id, &launch(key, pushed)).await.unwrap();
    assert!(delivered["session_uuid"].is_string(), "{delivered}");
    wait_for_worktree(&elsewhere).await;
    assert_eq!(
        git(&folder, &["rev-parse", "--abbrev-ref", "HEAD"]),
        "feat/linked"
    );
}

#[cfg(not(unix))]
async fn assert_launch_into_a_linked_folder(_: &AppState, _: &str, _: &Path) {}
