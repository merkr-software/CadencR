//! The HTTP service's own log file: the `tracing` lines the console shows,
//! kept on disk so a failure can be read after the fact (diagnostics carry no
//! message). The file never leaves the machine.
//!
//! - Only the HTTP service writes one. `mcp-serve` (one per agent session,
//!   many at once, its stderr read by the agent CLI) and `check-theme` (a
//!   one-shot report) keep logging to stderr only.
//! - [`placement`] picks the directory from the database; a lock in it
//!   refuses a second writer.
//! - [`filter`] keeps debug and trace output, raw provider traffic and prompt
//!   text out of the file, whatever `RUST_LOG` shows on the console.
//! - [`RETENTION`] bounds it; the directory is `0700`, the files `0600`.
//! - Lines logged before startup pins the data roots wait in a small buffer
//!   and are written first, so the file covers the whole run.
//! - Opening or writing it never stops the service: the first failure turns
//!   it off for the run, is reported once on stderr and shows in Settings
//!   (see [`status`]); the console keeps every line.

mod filter;
mod placement;
mod rotating;
mod sink;
mod status;

use std::fmt::Display;
use std::path::Path;
use std::time::Duration;

use tracing::Subscriber;
use tracing_subscriber::field::RecordFields;
use tracing_subscriber::fmt::format::{DefaultFields, Writer};
use tracing_subscriber::fmt::{FormatFields, MakeWriter};
use tracing_subscriber::registry::LookupSpan;
use tracing_subscriber::Layer;

use crate::shared::discard;
use filter::FileFilter;
use placement::AppLocations;
use rotating::{FileError, Retention, RotatingFile};
use sink::ServiceLog;
pub use status::{ServiceLogOffReason, ServiceLogStatus};

/// Include runtime diagnostics that used to originate in the service crate.
pub const DEFAULT_FILTER: &str =
    "cadencr_service=info,cadencr_host=info,cadencr_base=info,cadencr_git=info,cadencr_agents=info,cadencr_projects=info,cadencr_conversations=info,cadencr_mesh=info,cadencr_plugins=info,cadencr_schedules=info,cadencr_editor=info,cadencr_terminal=info,cadencr_mcp=info,cadencr_agent_api=info,cadencr_claude_code=info,cadencr_codex=info,cadencr_opencode=info,cadencr_acp=info,cadencr_acp_runtime=info,cadencr_process=info";

/// Up to 10 MiB in `service.log` plus four previous files: about 50 MiB.
const RETENTION: Retention = Retention::new(10 * 1024 * 1024, 4);
/// How long startup waits for the log's lock: the service that held the
/// database before this one may still be exiting with it.
const LOCK_WAIT: Duration = Duration::from_millis(2500);

static SERVICE_LOG: ServiceLog = ServiceLog::new();

/// The file half of the HTTP service's subscriber, under the console's filter
/// and [`filter`]'s: the same lines, without colors. They are held until
/// [`start`].
pub fn layer<S>() -> impl Layer<S>
where
    S: Subscriber + for<'span> LookupSpan<'span>,
{
    file_layer(|| &SERVICE_LOG, || SERVICE_LOG.accepting())
}

/// Where this run's log is, or why there is none.
pub fn status() -> ServiceLogStatus {
    SERVICE_LOG.status()
}

/// Close the log and release its lock as the service stops, next to the
/// database lock, so a successor that gets the database gets the log too.
pub fn close() {
    SERVICE_LOG.close();
}

/// Open this run's log once the data roots are pinned. `database` is the
/// resolved path the startup lock holds; `isolated_roots` is whether
/// `--data-dir` chose the roots. Never fails the startup: a problem is
/// reported on stderr and in [`status`], and the service runs on.
pub async fn start(database: &Path, isolated_roots: bool) {
    let attached = match open(database, isolated_roots, LOCK_WAIT).await {
        Ok(file) => SERVICE_LOG.attach(file),
        Err((reason, error)) => {
            SERVICE_LOG.turn_off(reason);
            Err(error)
        }
    };
    match attached {
        Ok(path) => {
            record_panics();
            tracing::info!(
                version = env!("CARGO_PKG_VERSION"),
                "service log: {}",
                path.display()
            );
        }
        Err(error) => discard::stderr_notice(off_notice(&error)),
    }
}

async fn open(
    database: &Path,
    isolated_roots: bool,
    wait: Duration,
) -> Result<RotatingFile, (ServiceLogOffReason, anyhow::Error)> {
    let dir = AppLocations::resolve()
        .map_err(anyhow::Error::msg)
        .and_then(|app| app.log_dir_for(database, isolated_roots))
        .map_err(|error| (ServiceLogOffReason::OpenFailed, error))?;
    open_waiting(&dir, wait).await.map_err(off_reason)
}

fn off_reason(error: FileError) -> (ServiceLogOffReason, anyhow::Error) {
    match error {
        FileError::InUse(_) => (ServiceLogOffReason::InUse, error.into()),
        FileError::Failed(error) => (ServiceLogOffReason::OpenFailed, error),
    }
}

/// Retry a held lock with a growing pause until `wait` is spent.
async fn open_waiting(dir: &Path, wait: Duration) -> Result<RotatingFile, FileError> {
    let deadline = tokio::time::Instant::now() + wait;
    let mut pause = Duration::from_millis(50);
    loop {
        match RotatingFile::open(dir, RETENTION) {
            Err(FileError::InUse(_)) if tokio::time::Instant::now() + pause <= deadline => {
                tokio::time::sleep(pause).await;
                pause = (pause * 2).min(Duration::from_millis(500));
            }
            opened => return opened,
        }
    }
}

fn off_notice(error: &anyhow::Error) -> String {
    format!("Cadencr keeps no service log this run; the console has every line: {error:#}")
}

fn file_layer<S, W, A>(writer: W, accepting: A) -> impl Layer<S>
where
    S: Subscriber + for<'span> LookupSpan<'span>,
    W: for<'writer> MakeWriter<'writer> + 'static,
    A: Fn() -> bool + Send + Sync + 'static,
{
    tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .fmt_fields(PlainFields::default())
        .with_writer(writer)
        .with_filter(FileFilter::new(accepting))
}

/// The console's field formatter under a type of its own. Span fields are
/// formatted once per formatter type and shared, so reusing `DefaultFields`
/// would copy the console's colors into the file.
#[derive(Default)]
struct PlainFields(DefaultFields);

impl<'writer> FormatFields<'writer> for PlainFields {
    fn format_fields<R: RecordFields>(
        &self,
        writer: Writer<'writer>,
        fields: R,
    ) -> std::fmt::Result {
        self.0.format_fields(writer, fields)
    }
}

/// The default hook prints a panic on stderr, outside `tracing`. Keep it in
/// the file as well: a `service_panic` diagnostic carries no message.
fn record_panics() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        on_panic(&SERVICE_LOG, info, || previous(info));
    }));
}

/// The file first, then the hook that was installed before (the default
/// one prints the panic on stderr).
fn on_panic(log: &ServiceLog, info: &dyn Display, previous: impl FnOnce()) {
    let thread = std::thread::current();
    log.record(&panic_line(thread.name().unwrap_or("<unnamed>"), info));
    previous();
}

/// `info` reads `panicked at <file>:<line>:<column>:` and the message, as the
/// default hook prints it.
fn panic_line(thread: &str, info: &dyn Display) -> String {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Micros, true);
    format!("{now} ERROR panic: thread '{thread}' {info}\n")
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use tracing_subscriber::layer::SubscriberExt as _;

    use super::*;

    fn attached(root: &Path) -> (Arc<ServiceLog>, std::path::PathBuf) {
        let log = Arc::new(ServiceLog::new());
        let file = RotatingFile::open(root, RETENTION)
            .map_err(anyhow::Error::from)
            .unwrap();
        let path = log.attach(file).unwrap();
        (log, path)
    }

    fn file_layer_of<S>(log: &Arc<ServiceLog>) -> impl Layer<S>
    where
        S: Subscriber + for<'span> LookupSpan<'span>,
    {
        let accepting = Arc::clone(log);
        file_layer(Arc::clone(log), move || accepting.accepting())
    }

    #[test]
    fn the_file_gets_the_console_lines_without_colors() {
        let root = tempfile::tempdir().unwrap();
        let (log, path) = attached(root.path());
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new(DEFAULT_FILTER))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_ansi(true)
                    .with_writer(std::io::sink),
            )
            .with(file_layer_of(&log));

        tracing::subscriber::with_default(subscriber, || {
            let span = tracing::info_span!("request", path = "/api/x");
            let _entered = span.enter();
            tracing::warn!(
                code = "NOT_FOUND",
                error = "no such thing",
                "request rejected"
            );
            tracing::debug!("filtered out like on the console");
            tracing::info!(target: "cadencr_service", "service startup");
            tracing::info!(target: "cadencr_claude_code::catalog", "model probe");
            tracing::warn!(target: "claude_agent_sdk_rs", "raw transport");
            tracing::info!(target: "cadencr_codex::events", "provider retry");
            tracing::warn!(target: "cadencr_agent_api::catalog_cache", "catalog unavailable");
            tracing::warn!(target: "cadencr_conversations::ws_session::handler::transport::socket", "slow socket");
            tracing::warn!(target: "codex_app_server_sdk_rs", "raw transport");
            tracing::warn!(target: "cadencr_opencode::acp::inventory", "unreadable MCP config");
            tracing::warn!(target: "opencode_sdk_rs", "raw transport");
            tracing::info!(target: "cadencr_acp::client", "client ready");
            tracing::info!(target: "cadencr_acp_runtime::runtime", "session ended");
            tracing::info!(target: "cadencr_process::process_group", "group stopped");
            tracing::warn!(target: "acp", "raw transport");
        });

        let written = std::fs::read_to_string(path).unwrap();
        assert_eq!(written.lines().count(), 10, "{written}");
        assert!(written.contains("slow socket"), "{written}");
        assert!(written.contains("service startup"), "{written}");
        assert!(written.contains("unreadable MCP config"), "{written}");
        assert!(written.contains("client ready"), "{written}");
        assert!(written.contains("session ended"), "{written}");
        assert!(written.contains("group stopped"), "{written}");
        assert!(written.contains("model probe"), "{written}");
        assert!(written.contains("provider retry"), "{written}");
        assert!(written.contains("catalog unavailable"), "{written}");
        assert!(!written.contains("raw transport"), "{written}");
        assert!(!written.contains('\u{1b}'), "{written:?}");
        assert!(
            written.contains(" WARN request{path=\"/api/x\"}: "),
            "{written}"
        );
        assert!(written.contains("request rejected"), "{written}");
        assert!(written.contains("code=\"NOT_FOUND\""), "{written}");
        // An RFC 3339 UTC timestamp leads every line.
        let timestamp = written.split(' ').next().unwrap();
        assert!(
            chrono::DateTime::parse_from_rfc3339(timestamp).is_ok(),
            "{timestamp}"
        );
    }

    #[test]
    fn debug_output_raw_traffic_and_prompts_stay_on_the_console() {
        let root = tempfile::tempdir().unwrap();
        let (log, path) = attached(root.path());
        let console = Arc::new(Mutex::new(Vec::<u8>::new()));
        let sink = Arc::clone(&console);
        let subscriber = tracing_subscriber::registry()
            .with(tracing_subscriber::EnvFilter::new("trace"))
            .with(
                tracing_subscriber::fmt::layer()
                    .with_ansi(false)
                    .with_writer(move || ConsoleCopy(Arc::clone(&sink))),
            )
            .with(file_layer_of(&log));

        tracing::subscriber::with_default(subscriber, || {
            tracing::info!("kept");
            tracing::debug!("a debug line");
            tracing::trace!("a trace line");
            tracing::info!(prompt = "my secret prompt", "spawning runtime query");
            tracing::warn!(stdin_json = "{\"type\":\"user\"}", "stdin json");
            tracing::warn!(received = "{\"raw\":1}", "raw value");
            tracing::warn!(target: "acp", "agent stderr line");
            tracing::warn!(target: "some_sdk::query", "kept from the sdk");
        });

        let written = std::fs::read_to_string(path).unwrap();
        let kept: Vec<_> = written
            .lines()
            .map(|line| line.rsplit(": ").next())
            .collect();
        assert_eq!(kept, [Some("kept"), Some("kept from the sdk")], "{written}");
        let console = String::from_utf8(console.lock().unwrap().clone()).unwrap();
        for line in [
            "a debug line",
            "a trace line",
            "my secret prompt",
            "stdin json",
            "raw value",
            "agent stderr line",
        ] {
            assert!(
                console.contains(line),
                "the console keeps {line:?}: {console}"
            );
        }
    }

    struct ConsoleCopy(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for ConsoleCopy {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_closed_file_stops_formatting_its_events() {
        let formatted = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&formatted);
        let log = Arc::new(ServiceLog::new());
        let accepting = Arc::clone(&log);
        let subscriber = tracing_subscriber::registry().with(file_layer(
            move || {
                counter.fetch_add(1, Ordering::Relaxed);
                std::io::sink()
            },
            move || accepting.accepting(),
        ));

        tracing::subscriber::with_default(subscriber, || {
            tracing::info!("formatted while the file may still open");
            log.turn_off(ServiceLogOffReason::OpenFailed);
            tracing::info!("not formatted");
        });
        assert_eq!(formatted.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn startup_waits_briefly_for_a_log_still_held_by_its_predecessor() {
        let root = tempfile::tempdir().unwrap();
        let held = RotatingFile::open(root.path(), RETENTION)
            .map_err(anyhow::Error::from)
            .unwrap();
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(held);
        });
        assert!(open_waiting(root.path(), Duration::from_secs(5))
            .await
            .is_ok());
        release.join().unwrap();

        let _held = crate::shared::secure_fs::retake_lock(|| {
            RotatingFile::open(root.path(), RETENTION).map_err(anyhow::Error::from)
        });
        let refused = open_waiting(root.path(), Duration::from_millis(120)).await;
        assert!(matches!(refused, Err(FileError::InUse(_))));
    }

    #[tokio::test]
    async fn a_held_folder_is_in_use_and_a_broken_one_failed_to_open() {
        let root = tempfile::tempdir().unwrap();
        let _held = RotatingFile::open(root.path(), RETENTION)
            .map_err(anyhow::Error::from)
            .unwrap();
        let held = open_waiting(root.path(), Duration::ZERO).await;
        assert!(matches!(
            held.map_err(off_reason),
            Err((ServiceLogOffReason::InUse, _))
        ));

        let not_a_dir = root.path().join("file");
        std::fs::write(&not_a_dir, b"").unwrap();
        let broken = open_waiting(&not_a_dir, Duration::ZERO).await;
        assert!(matches!(
            broken.map_err(off_reason),
            Err((ServiceLogOffReason::OpenFailed, _))
        ));
    }

    #[test]
    fn a_log_that_cannot_open_is_reported_with_its_cause() {
        let error = anyhow::anyhow!("open private file /x/service.log").context("lock /x");
        assert_eq!(
            off_notice(&error),
            "Cadencr keeps no service log this run; the console has every line: lock /x: \
             open private file /x/service.log"
        );
    }

    #[test]
    fn a_panic_is_recorded_then_handed_to_the_previous_hook() {
        let root = tempfile::tempdir().unwrap();
        let (log, path) = attached(root.path());
        let mut handed_on = false;
        on_panic(&log, &"panicked at src/x.rs:1:2:\nboom", || {
            handed_on = true
        });

        assert!(handed_on);
        let written = std::fs::read_to_string(path).unwrap();
        assert!(
            written.ends_with(" panicked at src/x.rs:1:2:\nboom\n"),
            "{written}"
        );
        assert!(written.contains(" ERROR panic: thread '"), "{written}");
    }

    #[test]
    fn a_panic_line_reads_like_the_default_hook() {
        let line = panic_line("tokio-runtime-worker", &"panicked at src/x.rs:1:2:\nboom");
        let (timestamp, rest) = line.split_once(' ').unwrap();
        assert!(
            chrono::DateTime::parse_from_rfc3339(timestamp).is_ok(),
            "{timestamp}"
        );
        assert_eq!(
            rest,
            "ERROR panic: thread 'tokio-runtime-worker' panicked at src/x.rs:1:2:\nboom\n"
        );
    }
}
