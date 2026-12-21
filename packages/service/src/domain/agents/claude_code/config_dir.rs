//! The directory Claude Code keeps its configuration in for a profile:
//! settings, agents, skills, plugins and the `projects/` session transcripts.
//!
//! A profile may move it (`CLAUDE_CONFIG_DIR`, or another `HOME`), so every
//! reader resolves it here, from the environment the CLI runs with, instead of
//! assuming `~/.claude`. The rule is the same on macOS and Linux: Claude Code
//! does not follow XDG.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::domain::imports::claude_code_jsonl::encode_project_path;
use crate::error::AppError;

const CONFIG_DIR_VAR: &str = "CLAUDE_CONFIG_DIR";
const USER_FILE: &str = ".claude.json";

/// Claude Code's directory under `profile_env` (none: the service's own
/// environment). `None` only when no home directory resolves.
pub fn for_env(profile_env: Option<&HashMap<String, String>>) -> Option<PathBuf> {
    resolve(
        profile_env.unwrap_or(&HashMap::new()),
        |key| std::env::var_os(key),
        dirs::home_dir(),
    )
}

/// Claude Code's user file (`.claude.json`) under `profile_env` (none: the
/// service's own environment).
pub fn user_file_for_env(profile_env: Option<&HashMap<String, String>>) -> Option<PathBuf> {
    resolve_user_file(
        profile_env.unwrap_or(&HashMap::new()),
        |key| std::env::var_os(key),
        dirs::home_dir(),
    )
}

/// Claude Code's directory under the named profile (none: the active one).
pub fn for_profile(profile: Option<&str>) -> Result<PathBuf, AppError> {
    let (name, env) = super::profiles::resolve_profile_env_by_name(profile)?;
    for_env(env.as_ref()).ok_or_else(|| {
        AppError::internal(format!(
            "could not resolve Claude Code's configuration directory for profile '{name}': no home directory"
        ))
    })
}

/// Where Claude Code writes the session transcripts of `project_path`.
pub fn transcripts_dir(config_dir: &Path, project_path: &Path) -> PathBuf {
    config_dir
        .join("projects")
        .join(encode_project_path(project_path))
}

/// `CLAUDE_CONFIG_DIR` as the profile, then the process, sets it; else
/// `.claude` under the profile's `HOME`, then the user's home.
fn resolve(
    profile_env: &HashMap<String, String>,
    process_env: impl Fn(&str) -> Option<OsString>,
    user_home: Option<PathBuf>,
) -> Option<PathBuf> {
    explicit_dir(profile_env, process_env)
        .or_else(|| home(profile_env, user_home).map(|home| home.join(".claude")))
}

/// Claude Code's user file (`.claude.json`, user and per-project MCP servers):
/// in `CLAUDE_CONFIG_DIR` when it is set, else in the home itself, beside
/// `.claude`.
fn resolve_user_file(
    profile_env: &HashMap<String, String>,
    process_env: impl Fn(&str) -> Option<OsString>,
    user_home: Option<PathBuf>,
) -> Option<PathBuf> {
    explicit_dir(profile_env, process_env)
        .or_else(|| home(profile_env, user_home))
        .map(|dir| dir.join(USER_FILE))
}

fn explicit_dir(
    profile_env: &HashMap<String, String>,
    process_env: impl Fn(&str) -> Option<OsString>,
) -> Option<PathBuf> {
    profile_env
        .get(CONFIG_DIR_VAR)
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            process_env(CONFIG_DIR_VAR)
                .filter(|dir| !dir.is_empty())
                .map(PathBuf::from)
        })
}

fn home(profile_env: &HashMap<String, String>, user_home: Option<PathBuf>) -> Option<PathBuf> {
    profile_env.get("HOME").map(PathBuf::from).or(user_home)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    #[test]
    fn the_profile_config_dir_wins_over_the_process() {
        let process = |_: &str| Some(OsString::from("/process/claude"));
        let dir = resolve(
            &env(&[("CLAUDE_CONFIG_DIR", "/profiles/work")]),
            process,
            None,
        );
        assert_eq!(dir, Some(PathBuf::from("/profiles/work")));
    }

    #[test]
    fn the_process_config_dir_comes_next() {
        let process = |_: &str| Some(OsString::from("/process/claude"));
        let dir = resolve(&env(&[("HOME", "/profiles/home")]), process, None);
        assert_eq!(dir, Some(PathBuf::from("/process/claude")));
    }

    #[test]
    fn a_profile_home_moves_the_default_config_dir() {
        let none = |_: &str| None;
        let user = Some(PathBuf::from("/Users/me"));
        assert_eq!(
            resolve(&env(&[("HOME", "/profiles/home")]), none, user.clone()),
            Some(PathBuf::from("/profiles/home/.claude"))
        );
        assert_eq!(
            resolve(&env(&[]), none, user),
            Some(PathBuf::from("/Users/me/.claude"))
        );
    }

    #[test]
    fn an_empty_config_dir_is_unset() {
        let process = |_: &str| Some(OsString::new());
        let user = Some(PathBuf::from("/home/me"));
        assert_eq!(
            resolve(&env(&[("CLAUDE_CONFIG_DIR", "")]), process, user),
            Some(PathBuf::from("/home/me/.claude"))
        );
    }

    #[test]
    fn the_user_file_follows_the_config_dir_else_sits_in_the_home() {
        let none = |_: &str| None;
        let user = Some(PathBuf::from("/Users/me"));
        assert_eq!(
            resolve_user_file(
                &env(&[("CLAUDE_CONFIG_DIR", "/profiles/work")]),
                none,
                user.clone()
            ),
            Some(PathBuf::from("/profiles/work/.claude.json"))
        );
        assert_eq!(
            resolve_user_file(&env(&[("HOME", "/profiles/home")]), none, user.clone()),
            Some(PathBuf::from("/profiles/home/.claude.json"))
        );
        assert_eq!(
            resolve_user_file(&env(&[]), none, user),
            Some(PathBuf::from("/Users/me/.claude.json"))
        );
    }

    #[test]
    fn transcripts_live_under_the_encoded_project_path() {
        assert_eq!(
            transcripts_dir(Path::new("/cfg"), Path::new("/Users/me/.cadencr/wt")),
            PathBuf::from("/cfg/projects/-Users-me--cadencr-wt")
        );
    }
}

#[cfg(test)]
mod branching_tests {
    use super::super::{config_dir, PROVIDER_ID};
    use crate::domain::agents::adapter::{BranchContext, BranchError, BranchResult};
    use crate::domain::agents::runtime_adapter;
    use serde_json::json;
    use serde_json::Value;
    use std::path::Path;

    use crate::shared::test_env::{async_env_lock, EnvVarGuard};

    async fn truncate_before(ctx: &BranchContext) -> Result<BranchResult, BranchError> {
        runtime_adapter(PROVIDER_ID)
            .unwrap()
            .session_branching()
            .expect("Claude supports session branching")
            .truncate_before(ctx)
            .await
    }

    /// Point the default Claude config dir at a temp tree by overriding HOME
    /// (and clearing any `CLAUDE_CONFIG_DIR`). The caller must already hold
    /// the env lock; the returned guards restore both (and keep the tempdir
    /// alive) for the rest of the test.
    fn set_home(home: tempfile::TempDir) -> (tempfile::TempDir, [EnvVarGuard; 2]) {
        let guards = [
            EnvVarGuard::set("HOME", home.path().to_str().unwrap()),
            EnvVarGuard::remove("CLAUDE_CONFIG_DIR"),
        ];
        (home, guards)
    }

    /// The default profile's transcripts dir for `cwd`.
    fn transcripts(cwd: &Path) -> std::path::PathBuf {
        config_dir::transcripts_dir(&config_dir::for_profile(None).unwrap(), cwd)
    }

    /// Build a temp projects dir + transcript for `cwd` under the current HOME.
    fn write_transcript(cwd: &Path, session_id: &str, lines: &[Value]) {
        write_transcript_in(&transcripts(cwd), session_id, lines);
    }

    fn write_transcript_in(dir: &Path, session_id: &str, lines: &[Value]) {
        std::fs::create_dir_all(dir).unwrap();
        let mut body = String::new();
        for line in lines {
            body.push_str(&serde_json::to_string(line).unwrap());
            body.push('\n');
        }
        std::fs::write(dir.join(format!("{session_id}.jsonl")), body).unwrap();
    }

    #[tokio::test]
    async fn truncate_before_writes_a_prefixed_transcript_under_a_new_id() {
        let _env = async_env_lock().lock().await;
        let (_home, _home_guard) = set_home(tempfile::tempdir().unwrap());
        let cwd = Path::new("/Users/test/proj");
        let lines = vec![
            json!({"type": "user", "uuid": "p1", "sessionId": "src", "message": {"role": "user", "content": "first"}}),
            json!({"type": "assistant", "uuid": "a1", "sessionId": "src", "message": {"role": "assistant", "content": [{"type": "text", "text": "ok"}]}}),
            json!({"type": "user", "uuid": "p2", "sessionId": "src", "message": {"role": "user", "content": "second"}}),
            json!({"type": "assistant", "uuid": "a2", "sessionId": "src", "message": {"role": "assistant", "content": [{"type": "text", "text": "done"}]}}),
        ];
        write_transcript(cwd, "src", &lines);
        let source = transcripts(cwd).join("src.jsonl");
        let original = std::fs::read(&source).unwrap();

        let ctx = BranchContext {
            cwd: cwd.to_path_buf(),
            profile: None,
            source_runtime_session_id: "src".to_string(),
            cut_provider_uuid: None,
            cut_user_ordinal: 2, // cut before the 2nd prompt → keep p1, a1
        };
        let result = truncate_before(&ctx).await.unwrap();

        let dir = transcripts(cwd);
        let new_path = dir.join(format!("{}.jsonl", result.new_runtime_session_id));
        let kept = std::fs::read_to_string(&new_path).unwrap();
        let kept_lines: Vec<Value> = kept
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect();
        assert_eq!(kept_lines.len(), 2, "only the pre-cut prefix is kept");
        assert_eq!(kept_lines[0]["uuid"], "p1");
        for line in &kept_lines {
            assert_eq!(line["sessionId"], result.new_runtime_session_id);
        }
        // Source transcript is untouched (fork must not disturb the origin).
        assert_eq!(std::fs::read(source).unwrap(), original);
    }

    #[tokio::test]
    async fn truncate_before_errors_when_transcript_missing() {
        let _env = async_env_lock().lock().await;
        let (_home, _home_guard) = set_home(tempfile::tempdir().unwrap());
        let ctx = BranchContext {
            cwd: Path::new("/Users/test/missing").to_path_buf(),
            profile: None,
            source_runtime_session_id: "nope".to_string(),
            cut_provider_uuid: None,
            cut_user_ordinal: 1,
        };
        let err = truncate_before(&ctx).await.unwrap_err();
        assert!(matches!(err, BranchError::Unsupported(_)), "{err}");
    }

    #[tokio::test]
    async fn truncate_before_tolerates_a_malformed_tail_line() {
        let _env = async_env_lock().lock().await;
        let (_home, _home_guard) = set_home(tempfile::tempdir().unwrap());
        let cwd = Path::new("/Users/test/proj2");
        let lines = vec![
            json!({"type": "user", "uuid": "p1", "sessionId": "src", "message": {"role": "user", "content": "first"}}),
            json!({"type": "assistant", "uuid": "a1", "sessionId": "src", "message": {"role": "assistant", "content": []}}),
            json!({"type": "user", "uuid": "p2", "sessionId": "src", "message": {"role": "user", "content": "second"}}),
        ];
        write_transcript(cwd, "src", &lines);
        // Append a non-JSON line.
        let dir = transcripts(cwd);
        let path = dir.join("src.jsonl");
        let mut content = std::fs::read_to_string(&path).unwrap();
        content.push_str("this is not json\n");
        std::fs::write(&path, content).unwrap();

        let ctx = BranchContext {
            cwd: cwd.to_path_buf(),
            profile: None,
            source_runtime_session_id: "src".to_string(),
            cut_provider_uuid: Some("p2".to_string()),
            cut_user_ordinal: 2,
        };
        let result = truncate_before(&ctx).await.unwrap();
        let new_path = dir.join(format!("{}.jsonl", result.new_runtime_session_id));
        let kept = std::fs::read_to_string(new_path).unwrap();
        assert_eq!(kept.lines().count(), 2);
    }

    #[tokio::test]
    async fn truncate_before_rejects_a_malformed_middle_line() {
        let _env = async_env_lock().lock().await;
        let (_home, _home_guard) = set_home(tempfile::tempdir().unwrap());
        let cwd = Path::new("/Users/test/proj3");
        let dir = transcripts(cwd);
        std::fs::create_dir_all(&dir).unwrap();
        // A malformed line BEFORE the cut would shift the ordinal — surgery must
        // refuse it rather than silently drop it.
        let body = format!(
            "{}\nthis is not json\n{}\n",
            serde_json::json!({"type": "user", "uuid": "p1", "sessionId": "src", "message": {"role": "user", "content": "first"}}),
            serde_json::json!({"type": "user", "uuid": "p2", "sessionId": "src", "message": {"role": "user", "content": "second"}}),
        );
        std::fs::write(dir.join("src.jsonl"), body).unwrap();

        let ctx = BranchContext {
            cwd: cwd.to_path_buf(),
            profile: None,
            source_runtime_session_id: "src".to_string(),
            cut_provider_uuid: None,
            cut_user_ordinal: 2,
        };
        let err = truncate_before(&ctx).await.unwrap_err();
        assert!(matches!(err, BranchError::Surgery(_)), "{err}");
    }

    #[tokio::test]
    async fn truncate_before_branches_in_the_profile_config_dir() {
        let _env = async_env_lock().lock().await;
        let (home, _home_guard) = set_home(tempfile::tempdir().unwrap());
        let config = tempfile::tempdir().unwrap();
        let env = std::collections::HashMap::from([(
            "CLAUDE_CONFIG_DIR".to_string(),
            config.path().to_str().unwrap().to_string(),
        )]);
        super::super::profiles::upsert_profile("work", &env)
            .await
            .unwrap();
        let cwd = Path::new("/Users/test/profiled");
        let dir = config_dir::transcripts_dir(config.path(), cwd);
        let lines = vec![
            json!({"type": "user", "uuid": "p1", "sessionId": "src", "message": {"role": "user", "content": "first"}}),
            json!({"type": "user", "uuid": "p2", "sessionId": "src", "message": {"role": "user", "content": "second"}}),
        ];
        write_transcript_in(&dir, "src", &lines);

        let ctx = BranchContext {
            cwd: cwd.to_path_buf(),
            profile: Some("work".to_string()),
            source_runtime_session_id: "src".to_string(),
            cut_provider_uuid: None,
            cut_user_ordinal: 2,
        };
        let result = truncate_before(&ctx).await.unwrap();

        let branched = dir.join(format!("{}.jsonl", result.new_runtime_session_id));
        assert_eq!(
            std::fs::read_to_string(branched).unwrap().lines().count(),
            1
        );
        assert!(!home.path().join(".claude").exists());
    }
}
