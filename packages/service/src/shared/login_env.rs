//! Hydrate the service process env from the user's login shell so GUI launches
//! get the same `PATH`, signing, and SSH variables the user sees in Terminal.
//! All later service-spawned Git and agent subprocesses inherit this env.
//! Scope: macOS/Linux by default, best-effort, and bounded by a timeout.

use crate::shared::discard::cleanup;
use std::collections::HashSet;
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::time::timeout;

const LOGIN_ENV_TIMEOUT: Duration = Duration::from_secs(8);
const LOGIN_ENV_SENTINEL: &str = "__CADENCR_LOGIN_ENV_START__";

/// Vars whose values must come from the login shell, even if launchd
/// already exported a (worse) value. `PATH` is the canonical case: launchd
/// hands us `/usr/bin:/bin:/usr/sbin:/sbin`, the login shell hands us the
/// user's real path including Homebrew, asdf, mise, etc.
const ALWAYS_OVERRIDE: &[&str] = &[
    "SHELL",
    "PATH",
    "MANPATH",
    "INFOPATH",
    "GPG_TTY",
    "GNUPGHOME",
    "SSH_AUTH_SOCK",
    "SSH_AGENT_PID",
    "GPG_AGENT_INFO",
    "PINENTRY_USER_DATA",
    "HOMEBREW_PREFIX",
    "HOMEBREW_CELLAR",
    "HOMEBREW_REPOSITORY",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
];

/// Vars we never copy from the login shell: Cadencr-owned state, shell
/// bookkeeping, dynamic-loader injection vectors, and malformed env names.
fn is_blocked(key: &str) -> bool {
    if key.is_empty() {
        return true;
    }
    if matches!(
        key,
        "PWD"
            | "OLDPWD"
            | "SHLVL"
            | "_"
            | "TMPDIR_SECRET"
            | "XPC_SERVICE_NAME"
            | "DYLD_INSERT_LIBRARIES"
            | "DYLD_LIBRARY_PATH"
            | "DYLD_FALLBACK_LIBRARY_PATH"
            | "DYLD_FRAMEWORK_PATH"
            | "DYLD_FALLBACK_FRAMEWORK_PATH"
            | "LD_PRELOAD"
            | "LD_LIBRARY_PATH"
            | "LD_AUDIT"
    ) {
        return true;
    }
    if key.starts_with("CADENCR_") {
        return true;
    }
    if !is_valid_env_name(key) {
        return true;
    }
    false
}

/// POSIX-ish env var name check: first char `[A-Za-z_]`, rest
/// `[A-Za-z0-9_]`. Cheap and avoids pulling in a regex dep.
fn is_valid_env_name(key: &str) -> bool {
    let mut chars = key.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// What the user's login shell reported, read but not yet merged into the
/// process env (see [`capture_login_shell`] and [`apply_login_shell`]).
#[derive(Debug)]
pub enum LoginShellCapture {
    /// Hydration is off (`CADENCR_SKIP_LOGIN_ENV=1`) or unsupported here.
    Skipped,
    Failed(String),
    Captured {
        shell: String,
        raw: String,
    },
}

/// Run the user's login shell and read its env, without touching ours. A heavy
/// rc file takes hundreds of milliseconds here, so startup runs this beside
/// work that spawns no subprocess and reads no variable the shell can set.
pub async fn capture_login_shell() -> LoginShellCapture {
    if std::env::var("CADENCR_SKIP_LOGIN_ENV").is_ok_and(|v| v == "1") {
        tracing::info!("login-shell env hydration skipped (CADENCR_SKIP_LOGIN_ENV=1)");
        return LoginShellCapture::Skipped;
    }

    // macOS launchd and Linux desktop launchers often omit the user's
    // interactive shell PATH, which hides agent CLIs installed in user dirs.
    if !cfg!(any(target_os = "macos", target_os = "linux")) {
        return LoginShellCapture::Skipped;
    }

    let shell = crate::shared::login_shell::resolve_login_shell().await;
    match capture_login_shell_env(&shell).await {
        Ok(raw) => LoginShellCapture::Captured { shell, raw },
        Err(error) => LoginShellCapture::Failed(error),
    }
}

/// Merge a capture into the process env. Call it before anything spawns a
/// subprocess or reads a variable the user's shell may set: every child
/// inherits the env as it is at spawn time. Logs at info on success, warns on
/// failure — never panics. Returns the number of vars actually written.
pub async fn apply_login_shell(capture: LoginShellCapture) -> usize {
    let (shell, raw) = match capture {
        LoginShellCapture::Skipped => return 0,
        LoginShellCapture::Failed(e) => {
            tracing::warn!(
                "login-shell env hydration failed: {e}; continuing with the inherited env"
            );
            return crate::shared::ssh_env::hydrate_ssh_auth_sock().await;
        }
        LoginShellCapture::Captured { shell, raw } => (shell, raw),
    };

    let mut parsed = parse_env_null_separated(&raw);
    // `$SHELL` is inherited, never recomputed: `env -0` inside `shell -ilc`
    // reports back whatever SHELL the process already had (launchd's, often
    // `/bin/bash`), not the shell we just resolved and launched. Overwrite it
    // explicitly so PTYs spawned via `CommandBuilder::new_default_prog()`
    // actually get the user's configured login shell.
    parsed.retain(|(key, _)| key != "SHELL");
    parsed.push(("SHELL".to_string(), shell));

    let written = apply_env(parsed);
    written + crate::shared::ssh_env::hydrate_ssh_auth_sock().await
}

/// Spawn `$SHELL -ilc '<sentinel>; env -0'`: `-0` preserves multiline values,
/// `-i` sources rc files like `.zshrc`, and `-l` covers login profiles.
/// Detached from any terminal, an rc-file prompt reads end-of-file instead of
/// stalling hydration (or reading from the terminal `pnpm dev` runs in).
async fn capture_login_shell_env(shell: &str) -> Result<String, String> {
    let mut command = Command::new(shell);
    command
        .arg("-ilc")
        .arg(login_env_capture_script())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    crate::shared::terminal_shell::detach_from_terminal(&mut command);
    let mut child = command.spawn().map_err(|e| format!("spawn {shell}: {e}"))?;
    // Startup drops this capture when the database fails to open: the shell
    // (a session leader, see `detach_from_terminal`) and whatever its rc files
    // started go with it. Once the read is over, the shell is handled below.
    let mut group = crate::shared::process_group::KillGroupOnDrop::new(child.id());

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| "child stdout missing".to_string())?;

    // Give real terminal setups enough room to finish. Heavy zsh configs can
    // initialize Homebrew/asdf/mise/nvm/prompt plugins here; timing out too
    // aggressively leaves later subprocesses with launchd's stripped PATH.
    let read = async {
        let mut buf = Vec::with_capacity(8 * 1024);
        stdout
            .read_to_end(&mut buf)
            .await
            .map_err(|e| format!("read stdout: {e}"))?;
        Ok::<_, String>(String::from_utf8_lossy(&buf).into_owned())
    };

    let outcome = timeout(LOGIN_ENV_TIMEOUT, read).await;
    let raw_with_noise = match outcome {
        Ok(Ok(raw)) => {
            group.disarm();
            raw
        }
        Ok(Err(e)) => {
            group.kill();
            cleanup(child.wait().await, "reap the failed login shell");
            return Err(e);
        }
        Err(_) => {
            group.kill();
            cleanup(child.wait().await, "reap the timed-out login shell");
            return Err(format!(
                "shell hydration timed out after {}s",
                LOGIN_ENV_TIMEOUT.as_secs()
            ));
        }
    };
    let raw = strip_shell_startup_noise(raw_with_noise)?;

    // Reap the child so it doesn't show up as a zombie. Ignore the status:
    // an interactive shell can legitimately exit non-zero from rc-file
    // glitches and still have produced a valid env dump.
    cleanup(
        timeout(Duration::from_millis(500), child.wait()).await,
        "reap the login shell",
    );

    Ok(raw)
}

fn login_env_capture_script() -> String {
    format!("printf '%s' '{LOGIN_ENV_SENTINEL}'; env -0")
}

/// Cut everything the shell printed before the environment payload.
///
/// The sentinel can appear more than once before the payload. A login shell
/// may echo the command it runs (dash does when it starts interactive on a
/// runner without a tty), and that echo carries the marker. Shells like dash
/// also set `$_` to printf's last argument when `_` is already exported, so
/// `env -0` can echo the marker again as a variable value. The real marker is
/// the one directly followed by the first env record, so we match the first
/// occurrence whose next byte can start an env name.
fn strip_shell_startup_noise(mut raw: String) -> Result<String, String> {
    let mut search_from = 0;
    while let Some(found) = raw[search_from..].find(LOGIN_ENV_SENTINEL) {
        let index = search_from + found;
        let after = index + LOGIN_ENV_SENTINEL.len();
        let next = raw[after..].chars().next();
        if next.is_some_and(|c| c.is_ascii_alphabetic() || c == '_') {
            return Ok(raw.split_off(after));
        }
        search_from = after;
    }
    Err("shell env sentinel missing".to_string())
}

/// Parse the NUL-terminated `KEY=VALUE` records produced by `env -0`.
/// Returns `(key, value)` pairs in input order. Records without an `=`
/// are skipped (shouldn't happen in practice but cheap to defend against).
fn parse_env_null_separated(raw: &str) -> Vec<(String, String)> {
    raw.split('\0')
        .filter(|r| !r.is_empty())
        .filter_map(|record| {
            let (k, v) = record.split_once('=')?;
            Some((k.to_string(), v.to_string()))
        })
        .collect()
}

/// Merge `pairs` into the process env. `ALWAYS_OVERRIDE` keys win over
/// whatever launchd handed us; everything else is set only if currently
/// unset (so e.g. an explicitly-set `RUST_LOG` from the dev `.env` is
/// respected). Returns the number of vars actually written.
fn apply_env(pairs: Vec<(String, String)>) -> usize {
    let always: HashSet<&str> = ALWAYS_OVERRIDE.iter().copied().collect();
    let mut written = 0;
    for (key, value) in pairs {
        if is_blocked(&key) {
            continue;
        }
        let should_write = always.contains(key.as_str()) || std::env::var_os(&key).is_none();
        if !should_write {
            continue;
        }
        // SAFETY: `set_var` is unsafe in edition 2024 because it races with
        // concurrent reads. Startup applies the capture before any task that
        // reads env vars or spawns a process is started, so the race window
        // doesn't open.
        std::env::set_var(&key, &value);
        written += 1;
    }
    if written > 0 {
        tracing::info!("hydrated {written} env vars from login shell");
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Mutex, OnceLock};

    fn env_lock() -> &'static Mutex<()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
    }

    #[test]
    fn parses_null_separated_records() {
        let raw = "FOO=bar\0BAZ=qux=more\0EMPTY=\0";
        let parsed = parse_env_null_separated(raw);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0], ("FOO".into(), "bar".into()));
        assert_eq!(parsed[1], ("BAZ".into(), "qux=more".into()));
        assert_eq!(parsed[2], ("EMPTY".into(), "".into()));
    }

    #[test]
    fn parser_skips_records_without_equals() {
        let parsed = parse_env_null_separated("ORPHAN\0KEY=val\0");
        assert_eq!(parsed, vec![("KEY".into(), "val".into())]);
    }

    #[test]
    fn parser_handles_multiline_values() {
        // `env -0` emits NUL between records, so newlines inside a value
        // (e.g. an exported shell function) survive intact.
        let raw = "FN=line1\nline2\nline3\0NEXT=ok\0";
        let parsed = parse_env_null_separated(raw);
        assert_eq!(parsed[0].1, "line1\nline2\nline3");
        assert_eq!(parsed[1], ("NEXT".into(), "ok".into()));
    }

    #[test]
    fn blocks_cadencr_and_shell_bookkeeping() {
        assert!(is_blocked("PWD"));
        assert!(is_blocked("OLDPWD"));
        assert!(is_blocked("SHLVL"));
        assert!(is_blocked("_"));
        assert!(is_blocked("CADENCR_DB_PATH"));
        assert!(is_blocked("CADENCR_AUTH_TOKEN"));
        assert!(!is_blocked("SHELL"));
        assert!(!is_blocked("PATH"));
        assert!(!is_blocked("GPG_TTY"));
        assert!(!is_blocked("HOME"));
    }

    #[test]
    fn blocks_dyld_and_ldso_injection_vectors() {
        // Defense-in-depth: hardened-runtime macOS strips these at exec,
        // but dev / unsigned builds would otherwise inherit a user's shell
        // value and propagate it into every subprocess we spawn.
        assert!(is_blocked("DYLD_INSERT_LIBRARIES"));
        assert!(is_blocked("DYLD_LIBRARY_PATH"));
        assert!(is_blocked("DYLD_FALLBACK_LIBRARY_PATH"));
        assert!(is_blocked("DYLD_FRAMEWORK_PATH"));
        assert!(is_blocked("DYLD_FALLBACK_FRAMEWORK_PATH"));
        assert!(is_blocked("LD_PRELOAD"));
        assert!(is_blocked("LD_LIBRARY_PATH"));
        assert!(is_blocked("LD_AUDIT"));
    }

    #[test]
    fn blocks_malformed_env_names() {
        // If a user's rc file `echo`s noise to stdout before our `env -0`
        // runs, that noise gets glued onto the first record's key. Reject.
        assert!(is_blocked(""));
        assert!(is_blocked("hi\nKEY"));
        assert!(is_blocked("1STARTSWITHDIGIT"));
        assert!(is_blocked("HAS SPACE"));
        assert!(is_blocked("HAS-DASH"));
        assert!(is_blocked("HAS.DOT"));
        // Sanity: well-formed names still pass.
        assert!(!is_blocked("PATH"));
        assert!(!is_blocked("_LEADING_UNDERSCORE"));
        assert!(!is_blocked("MIXED_123_CASE_ok"));
    }

    #[test]
    fn validates_posix_env_names() {
        assert!(is_valid_env_name("PATH"));
        assert!(is_valid_env_name("_X"));
        assert!(is_valid_env_name("A1"));
        assert!(!is_valid_env_name(""));
        assert!(!is_valid_env_name("1A"));
        assert!(!is_valid_env_name("A B"));
        assert!(!is_valid_env_name("A=B"));
    }

    #[test]
    fn strips_shell_startup_noise_before_env_payload() {
        // Shells like dash leave `_=LOGIN_ENV_SENTINEL` in the `env -0` dump
        // when `_` is exported. The real marker is the one followed by an env
        // name, so the `_` copy (followed by a NUL) is left inside the payload
        // and `is_blocked("_")` skips it on apply.
        let raw = format!(
            "hello from rc\n{LOGIN_ENV_SENTINEL}PATH=/real/bin\0_={LOGIN_ENV_SENTINEL}\0NEXT=ok\0"
        );
        let clean = strip_shell_startup_noise(raw).expect("sentinel");
        let parsed = parse_env_null_separated(&clean);
        assert_eq!(parsed[0], ("PATH".to_string(), "/real/bin".to_string()));
        assert_eq!(parsed[1], ("_".to_string(), LOGIN_ENV_SENTINEL.to_string()));
        assert_eq!(parsed[2], ("NEXT".to_string(), "ok".to_string()));
    }

    #[test]
    fn ignores_a_shell_echo_of_the_capture_command() {
        // dash echoes the command it runs before running it, marker included.
        let raw = format!(
            "printf '%s' '{LOGIN_ENV_SENTINEL}'; env -0\n{LOGIN_ENV_SENTINEL}PATH=/real/bin\0"
        );
        let clean = strip_shell_startup_noise(raw).expect("sentinel");
        assert_eq!(
            parse_env_null_separated(&clean),
            vec![("PATH".to_string(), "/real/bin".to_string())]
        );
    }

    #[test]
    fn login_env_capture_script_uses_shared_sentinel() {
        let script = login_env_capture_script();
        assert!(script.contains(LOGIN_ENV_SENTINEL));
        assert!(script.ends_with("; env -0"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn capture_keeps_the_shell_env_after_its_startup_noise() {
        // `/bin/sh -ilc` (and `/bin/dash` where available, matching Ubuntu's
        // `/bin/sh`) stands in for the user's shell: the capture holds the env
        // printed after the sentinel, ready to be applied.
        let shells = ["/bin/sh", "/bin/dash"];
        for shell in shells {
            if shell != "/bin/sh" && !std::path::Path::new(shell).exists() {
                continue;
            }
            let raw = capture_login_shell_env(shell).await.expect("capture");
            let parsed = parse_env_null_separated(&raw);
            assert!(
                parsed.iter().any(|(key, _)| key == "PATH"),
                "{shell} capture omitted PATH"
            );
            assert!(
                !raw.starts_with(LOGIN_ENV_SENTINEL),
                "{shell} capture left sentinel prefix in raw output"
            );
            assert!(
                !parsed
                    .iter()
                    .any(|(key, _)| key.contains(LOGIN_ENV_SENTINEL)),
                "{shell} capture glued sentinel onto an env key"
            );
            assert!(
                !parsed
                    .iter()
                    .any(|(key, value)| !is_blocked(key) && value == LOGIN_ENV_SENTINEL),
                "{shell} capture leaked sentinel into an unblocked env entry"
            );
        }
    }

    /// Run real environment mutations in a child so parallel Git/process tests
    /// never observe the fake PATH, even briefly.
    #[test]
    fn apply_env_respects_override_and_blocklist() {
        const CHILD_MARKER: &str = "CADENCR_LOGIN_ENV_TEST_CHILD";
        if std::env::var_os(CHILD_MARKER).is_none() {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "shared::login_env::tests::apply_env_respects_override_and_blocklist",
                    "--nocapture",
                ])
                .env(CHILD_MARKER, "1")
                .output()
                .expect("spawn isolated environment test");
            assert!(
                output.status.success(),
                "isolated environment test failed:\n{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr),
            );
            return;
        }
        let _guard = env_lock().lock().unwrap();
        // Use unique-suffix keys so we can't collide with anything the
        // host environment or other tests might have set.
        let always = "PATH"; // genuinely in ALWAYS_OVERRIDE
        let fill_only = "CADENCR_LOGIN_ENV_TEST_FILL_42";
        let blocked = "CADENCR_LOGIN_ENV_TEST_BLOCKED_42";

        let prev_path = std::env::var(always).ok();
        let launch_path = prev_path
            .clone()
            .unwrap_or_else(|| "/usr/bin:/bin".to_string());
        let login_path = format!("/bin:{launch_path}");
        // PATH is process-global, so keep both fixture values executable-safe
        // for unrelated tests that may spawn a child concurrently.
        std::env::set_var(always, &launch_path);
        std::env::set_var(fill_only, "preexisting");
        std::env::remove_var(blocked);

        let pairs = vec![
            (always.into(), login_path.clone()),
            (fill_only.into(), "from-login".into()),
            (blocked.into(), "should-not-appear".into()),
        ];
        apply_env(pairs);

        assert_eq!(std::env::var(always).unwrap(), login_path);
        // Pre-existing non-override key keeps its value.
        assert_eq!(std::env::var(fill_only).unwrap(), "preexisting");
        // Blocked key never written.
        assert!(std::env::var(blocked).is_err());

        // Best-effort cleanup.
        std::env::remove_var(fill_only);
        if let Some(v) = prev_path {
            std::env::set_var(always, v);
        } else {
            std::env::remove_var(always);
        }
    }
}
