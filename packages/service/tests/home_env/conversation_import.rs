//! Importing Claude Code conversations over HTTP, from the user's home into a
//! project that is a subfolder of a real repository with linked worktrees.

use crate::common;

use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use cadencr_service::domain::imports::claude_code_jsonl::encode_project_path;
use common::worktree::HomeGuard;
use common::{git_in, start_migrated_test_server, TestServer};

struct Fixture {
    server: TestServer,
    home: tempfile::TempDir,
    /// The linked worktree of `feat/live`, outside Cadencr's own folder.
    live: PathBuf,
    /// The one of `feat/gone`, for a test to remove.
    gone: PathBuf,
    /// Dropped last: the paths above depend on it.
    _guard: HomeGuard,
}

impl Fixture {
    async fn new() -> Self {
        let home = tempfile::tempdir().unwrap();
        let guard = HomeGuard::set(home.path());
        // It would win over the home; every test of this binary that reads
        // the variable holds the guard's lock.
        std::env::remove_var("CLAUDE_CONFIG_DIR");
        let server = start_migrated_test_server().await;
        let repo = server.repo_path();
        std::fs::create_dir(repo.join("app")).unwrap();
        std::fs::write(repo.join("app/main.txt"), "app\n").unwrap();
        git_in(&repo, &["add", "."]);
        git_in(&repo, &["commit", "-m", "add app"]);
        let root = std::fs::canonicalize(server.tmp_dir.path()).unwrap();
        let [live, gone] = ["live", "gone"].map(|name| {
            let path = root.join(name);
            let branch = format!("feat/{name}");
            git_in(
                &repo,
                &["worktree", "add", "-b", &branch, path.to_str().unwrap()],
            );
            path
        });
        sqlx::query("UPDATE projects SET path = ? WHERE id = 1")
            .bind(repo.join("app").to_str().unwrap())
            .execute(&server.pool)
            .await
            .unwrap();
        Self {
            server,
            home,
            live,
            gone,
            _guard: guard,
        }
    }

    /// Save a conversation the way the CLI does when it runs in `cwd`.
    fn save(&self, id: &str, cwd: &Path, prompts: &[&str]) {
        let cwd = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf());
        let dir = self
            .home
            .path()
            .join(".claude/projects")
            .join(encode_project_path(&cwd));
        std::fs::create_dir_all(&dir).unwrap();
        let lines: Vec<String> = prompts
            .iter()
            .enumerate()
            .flat_map(|(turn, prompt)| {
                let line = |kind: &str, second: usize, content: Value| {
                    json!({
                        "type": kind, "uuid": format!("{id}-{kind}-{turn}"), "sessionId": id,
                        "cwd": cwd, "timestamp": format!("2026-01-01T00:0{turn}:0{second}Z"),
                        "message": {
                            "role": kind, "model": "claude-haiku-5-5", "content": content,
                        },
                    })
                    .to_string()
                };
                [
                    line("user", 0, json!(prompt)),
                    line(
                        "assistant",
                        1,
                        json!([{"type": "text", "text": format!("Reply to {prompt}")}]),
                    ),
                ]
            })
            .collect();
        std::fs::write(dir.join(format!("{id}.jsonl")), lines.join("\n")).unwrap();
    }

    async fn get(&self, path: &str) -> Value {
        let url = format!("{}{path}", self.server.base_url);
        let response = self.server.client.get(url).send().await.unwrap();
        assert_eq!(response.status(), 200, "GET {path}");
        response.json().await.unwrap()
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        let url = format!("{}{path}", self.server.base_url);
        let request = self.server.client.post(url).json(&body);
        let response = request.send().await.unwrap();
        let status = response.status();
        let text = response.text().await.unwrap();
        assert_eq!(status, 200, "POST {path}: {text}");
        serde_json::from_str(&text).unwrap()
    }

    async fn list(&self) -> Vec<Value> {
        let mut body = self
            .get("/api/projects/1/imports/claude_code/conversations")
            .await;
        serde_json::from_value(body["conversations"].take()).unwrap()
    }

    async fn import(&self, ids: &[&str]) -> Value {
        let started = self
            .post(
                "/api/projects/1/imports/claude_code",
                json!({ "session_ids": ids }),
            )
            .await;
        let job = format!("/api/imports/jobs/{}", started["job_id"].as_str().unwrap());
        for _ in 0..200 {
            let state = self.get(&job).await;
            if state["status"] == "done" {
                return state;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        panic!("the import job never finished");
    }
}

fn row<'a>(rows: &'a [Value], id: &str) -> &'a Value {
    rows.iter()
        .find(|row| row["source_session_id"] == id)
        .unwrap_or_else(|| panic!("{id} is not in {rows:?}"))
}

#[tokio::test]
async fn a_worktree_conversation_is_imported_where_it_ran() {
    let fx = Fixture::new().await;
    let repo = fx.server.repo_path();
    fx.save("in-project", &repo.join("app"), &["Fix the app"]);
    fx.save("in-worktree", &fx.live.join("app"), &["Remember 42"]);
    fx.save("in-removed", &fx.gone.join("app"), &["Lost"]);
    // Of the repository, not of this subfolder's project.
    fx.save("in-repo-root", &repo, &["Elsewhere"]);
    git_in(&repo, &["worktree", "remove", fx.gone.to_str().unwrap()]);

    let rows = fx.list().await;
    assert_eq!(rows.len(), 2, "{rows:?}");
    assert_eq!(row(&rows, "in-project")["location"]["kind"], "project");
    let listed = row(&rows, "in-worktree");
    let folder = fx.live.join("app");
    assert_eq!(listed["title"], "Remember 42");
    assert_eq!(listed["already_imported"], false);
    assert_eq!(
        listed["location"],
        json!({ "kind": "worktree", "path": folder, "branch": "feat/live" })
    );

    let job = fx.import(&["in-worktree", "in-removed"]).await;
    assert_eq!(job["skipped"][0]["source_session_id"], "in-removed");
    assert_eq!(job["skipped"][0]["reason"], "not_found");
    let feature_id = job["imported"][0]["feature_id"].as_i64().unwrap();
    assert_eq!(
        row(&fx.list().await, "in-worktree")["already_imported"],
        true
    );

    // It lives in its worktree: git reads that branch, not the project's.
    let status = fx
        .get(&format!("/api/git/status?feature_id={feature_id}"))
        .await;
    assert_eq!(status["current_branch"], "feat/live", "{status}");

    // Continued in the CLI since: syncing finds its log from the worktree.
    fx.save("in-worktree", &folder, &["Remember 42", "And 43"]);
    let synced = fx
        .post(&format!("/api/features/{feature_id}/refresh"), json!({}))
        .await;
    assert_eq!(synced["added"], 2, "{synced}");
}

#[tokio::test]
async fn a_worktree_removed_after_the_list_was_read_is_reported() {
    let fx = Fixture::new().await;
    fx.save("late", &fx.gone.join("app"), &["Soon gone"]);
    assert_eq!(fx.list().await.len(), 1);
    git_in(
        &fx.server.repo_path(),
        &["worktree", "remove", fx.gone.to_str().unwrap()],
    );

    let job = fx.import(&["late"]).await;

    assert_eq!(job["skipped"][0]["reason"], "worktree_missing", "{job}");
    assert_eq!(job["imported"], json!([]));
    assert!(fx.list().await.is_empty());
}

#[tokio::test]
async fn archiving_an_imported_conversation_keeps_the_users_worktree() {
    let fx = Fixture::new().await;
    fx.save("in-worktree", &fx.live.join("app"), &["Remember 42"]);
    let job = fx.import(&["in-worktree"]).await;
    let feature_id = job["imported"][0]["feature_id"].as_i64().unwrap();
    let worktrees = fx.get("/api/git/feature-worktrees?project_id=1").await;
    let recorded = worktrees
        .as_array()
        .unwrap()
        .iter()
        .find(|worktree| worktree["feature_id"] == feature_id)
        .unwrap();
    assert_eq!(recorded["external"], true, "{recorded}");
    assert_eq!(recorded["live"], true, "{recorded}");

    let archived = fx
        .post(
            &format!("/api/features/{feature_id}/archive"),
            json!({ "remove_worktree": true, "remove_branch": true }),
        )
        .await;

    let worktree = &archived["cleanup"]["worktree"];
    assert_eq!(worktree["status"], "blocked", "{archived}");
    assert_eq!(worktree["reason"], "external_worktree");
    assert!(fx.live.join("app").is_dir());
}
