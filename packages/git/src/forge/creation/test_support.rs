//! A forge that answers what a test says and remembers what it was sent, and
//! a repository with a remote of its own.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{OriginalUri, State};
use axum::http::{Method, StatusCode};
use axum::response::IntoResponse;
use axum::Router;
use serde_json::Value;
use sqlx::sqlite::SqlitePoolOptions;

use super::NewPr;
use crate::forge::provider::ForgeContext;
use crate::forge::test_support::context;
use crate::host::GitHost;
use crate::state::GitState;

pub fn new_pr(draft: bool) -> NewPr {
    NewPr {
        source_branch: "feature/forge".into(),
        target_branch: "main".into(),
        title: "Add forge integration".into(),
        body_markdown: "Why and how".into(),
        draft,
    }
}

#[derive(Debug, Clone)]
pub struct Sent {
    pub query: String,
    pub body: Value,
}

#[derive(Default)]
struct Recorded {
    /// Answers of a route in order; the last one repeats.
    answers: HashMap<String, Vec<(u16, Value)>>,
    sent: Vec<(String, Sent)>,
}

#[derive(Clone)]
pub struct FakeForge {
    recorded: Arc<Mutex<Recorded>>,
    base_url: String,
    host: GitHost,
}

impl FakeForge {
    pub fn start(host: GitHost) -> Self {
        let recorded = Arc::<Mutex<Recorded>>::default();
        let app = Router::new().fallback(answer).with_state(recorded.clone());
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let base_url = format!("http://{}", listener.local_addr().unwrap());
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });
        Self {
            recorded,
            base_url,
            host,
        }
    }

    /// Adds an answer of `METHOD /path`, given once the earlier ones are used.
    pub fn answer(self, route: &str, status: u16, body: Value) -> Self {
        let mut recorded = self.recorded.lock().unwrap();
        let answers = recorded.answers.entry(route.to_string()).or_default();
        answers.push((status, body));
        drop(recorded);
        self
    }

    pub fn context(&self) -> ForgeContext {
        context(self.base_url.clone(), self.host)
    }

    pub fn count(&self, route: &str) -> usize {
        let recorded = self.recorded.lock().unwrap();
        recorded
            .sent
            .iter()
            .filter(|(sent, _)| sent == route)
            .count()
    }

    /// The last request to `METHOD /path`.
    pub fn sent(&self, route: &str) -> Sent {
        let recorded = self.recorded.lock().unwrap();
        let found = recorded.sent.iter().rev().find(|(sent, _)| sent == route);
        found.expect("the route was asked").1.clone()
    }
}

async fn answer(
    State(recorded): State<Arc<Mutex<Recorded>>>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    body: String,
) -> axum::response::Response {
    let route = format!("{method} {}", uri.path());
    if method == Method::POST {
        // Long enough for a second click to land meanwhile.
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let mut recorded = recorded.lock().unwrap();
    recorded.sent.push((
        route.clone(),
        Sent {
            query: uri.query().unwrap_or_default().to_string(),
            body: serde_json::from_str(&body).unwrap_or(Value::Null),
        },
    ));
    let Some(answers) = recorded.answers.get_mut(&route) else {
        return (StatusCode::NOT_FOUND, format!("no answer for {route}")).into_response();
    };
    let (status, body) = if answers.len() > 1 {
        answers.remove(0)
    } else {
        answers[0].clone()
    };
    (StatusCode::from_u16(status).unwrap(), axum::Json(body)).into_response()
}

/// A conversation working on `feature/work`, cloned from a remote that Git
/// reaches on disk and that reads as a GitHub repository.
pub struct Repo {
    folder: tempfile::TempDir,
    pub state: GitState,
}

impl Repo {
    pub async fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let remote = folder.path().join("remote.git");
        let work = folder.path().join("work");
        std::fs::create_dir_all(&remote).unwrap();
        std::fs::create_dir_all(&work).unwrap();
        let repo = Self {
            state: state_for(&work).await,
            folder,
        };
        run(&remote, &["init", "-q", "--bare", "-b", "main"]);
        repo.git(&["init", "-q", "-b", "main"]);
        repo.git(&["config", "user.email", "test@example.com"]);
        repo.git(&["config", "user.name", "Test"]);
        repo.git(&["config", "commit.gpgsign", "false"]);
        let url = "https://github.com/acme/repo.git";
        repo.git(&["remote", "add", "origin", url]);
        let reached = format!("url.{}.insteadOf", remote.display());
        repo.git(&["config", &reached, url]);
        repo.commit("seed.txt", "seed\n", "initial");
        repo.git(&["push", "-q", "origin", "main"]);
        repo.git(&["checkout", "-q", "-b", "feature/work"]);
        repo
    }

    pub fn work(&self) -> PathBuf {
        self.folder.path().join("work")
    }

    pub fn git(&self, args: &[&str]) {
        run(&self.work(), args);
    }

    pub fn write(&self, path: &str, contents: &str) {
        let path = self.work().join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, contents).unwrap();
    }

    pub fn commit(&self, path: &str, contents: &str, message: &str) {
        self.write(path, contents);
        self.git(&["add", path]);
        self.git(&["commit", "-q", "-m", message]);
    }
}

fn run(dir: &std::path::Path, args: &[&str]) {
    let output = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(output.status.success(), "git {args:?}: {output:?}");
}

async fn state_for(work: &std::path::Path) -> GitState {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    for table in [
        "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, path TEXT, branch_prefix TEXT DEFAULT 'feature/')",
        "CREATE TABLE features (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL, title TEXT, status TEXT NOT NULL DEFAULT 'active', type TEXT NOT NULL DEFAULT 'ws-session')",
        "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, PRIMARY KEY(feature_id, key))",
        crate::linked_branches::repository::TEST_SCHEMA,
        "INSERT INTO features (id, project_id, title) VALUES (1, 1, 'feature')",
    ] {
        sqlx::query(table).execute(&pool).await.unwrap();
    }
    sqlx::query("INSERT INTO projects (id, name, path) VALUES (1, 'repo', ?)")
        .bind(work.to_string_lossy().as_ref())
        .execute(&pool)
        .await
        .unwrap();
    GitState::with_pool(pool)
}
