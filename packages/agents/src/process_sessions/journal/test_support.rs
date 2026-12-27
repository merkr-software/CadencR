//! A service that died while its providers ran, for the tests of what cleans
//! up after it. The restart and quit tests above this domain use it too.

use std::fs;
use std::future::Future;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use anyhow::Result;
use cli_discovery::{AnchorRecord, ChildSession, ChildSessionObserver};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use uuid::Uuid;

use super::{file, Journal, Lease};
use crate::shared::process_table::{retry_unproven, start_time, BootIdentity};

// Use the same launch messages as the service, without requiring the
// service binary to have been built. An integration test checks the
// actual binary's private launcher entry point.
const FIXTURE_LAUNCHER: &str = r#"#!/usr/bin/env python3
import os, signal, struct, sys
assert sys.argv[1] == '--internal-owned-provider-launch'
exec_status = int(os.environ.pop('CADENCR_OWNED_PROVIDER_EXEC_FD'))
os.set_inheritable(exec_status, False)
waiting, approve = os.pipe()
ready, announce = os.pipe()
first = os.fork()
if first == 0:
    os.close(exec_status)
    os.close(approve)
    os.close(ready)
    if os.fork() != 0:
        os._exit(0)
    os.setpgid(0, 0)
    os.dup2(waiting, 0)
    for fd in (waiting, 1, 2):
        os.close(fd)
    os.write(announce, struct.pack('=I', os.getpid()))
    if os.read(0, 1) != b'\x01':
        os._exit(1)
    os.write(announce, b'\x01')
    os.close(announce)
    signal.alarm(30)
    while True:
        signal.pause()
os.close(waiting)
os.close(announce)
os.waitpid(first, 0)
os.write(1, os.read(ready, 4))
assert os.read(0, 1) == b'\x01'
def read_exact(count):
    result = b''
    while len(result) < count:
        chunk = os.read(0, count - len(result))
        assert chunk
        result += chunk
    return result
assert 'OWNED_FIXTURE_ENV' not in os.environ
size, = struct.unpack('=I', read_exact(4))
target_env = dict(item.split(b'=', 1) for item in read_exact(size).split(b'\0') if item)
assert target_env[b'OWNED_FIXTURE_ENV'] == b'fixture=provider'
os.write(approve, b'\x01')
assert os.read(ready, 1) == b'\x01'
os.write(1, b'\x01')
os.execvpe(sys.argv[2], sys.argv[2:], target_env)
"#;

pub const WORKERS: &str = r#"
import os, signal, sys, time
from pathlib import Path

root = Path(sys.argv[1])

def heartbeat(name):
    end = time.monotonic() + 30
    with (root / name).open('a', buffering=1) as counter:
        while time.monotonic() < end and not (root / 'finish').exists():
            print(os.getppid(), file=counter)
            time.sleep(0.025)

if sys.argv[2] == 'witness':
    os.setsid()
    heartbeat('witness')
    sys.exit(0)

def start_worker(name, detached):
    ready, acknowledge = os.pipe()
    worker = os.fork()
    if worker == 0:
        os.close(ready)
        if detached:
            os.setsid()
        else:
            os.setpgid(0, 0)
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
        for fd in (0, 1, 2):
            os.close(fd)
        os.write(acknowledge, b'!')
        os.close(acknowledge)
        heartbeat(name)
        os._exit(0)
    os.close(acknowledge)
    assert os.read(ready, 1) == b'!'
    os.close(ready)
    return worker

print(start_worker('owned', False), start_worker('detached', True), flush=True)
assert sys.stdin.readline() == 'exit\n'
"#;

/// The process journal of one database, as a service of the given boot keeps it.
pub struct CrashedService(Journal);

impl CrashedService {
    pub fn new(database: &Path, database_key: &str, boot: BootIdentity) -> Result<Self> {
        Journal::for_boot(database, database_key, boot).map(Self)
    }

    /// Where the journal keeps the proof `id`.
    pub fn record_path(&self, id: Uuid) -> PathBuf {
        file(&self.0.directory, id)
    }

    pub async fn finish(&self, id: Uuid) -> Result<()> {
        self.0.finish(id).await
    }

    /// The production quit cleanup, with the boot it should believe in. A quit
    /// that could not prove a session empty in time is tried again.
    pub async fn reap_for_quit(
        database: &Path,
        database_key: &str,
        boot: BootIdentity,
    ) -> Result<()> {
        retry_unproven(
            || {
                let boot = std::future::ready(Ok(boot.clone()));
                Journal::reap_for_quit(database, database_key, boot)
            },
            |error| {
                error
                    .downcast_ref::<io::Error>()
                    .is_some_and(|error| error.kind() == io::ErrorKind::TimedOut)
            },
        )
        .await
    }

    /// Launch a provider under `directory`, then lose its leader without the
    /// cleanup the service would have run.
    pub async fn orphan_run(&self, directory: &Path, launcher: &Path) -> OrphanedRun {
        orphan_run(directory, launcher, &self.0).await
    }
}

/// Write the launcher [`CrashedService::orphan_run`] starts providers with.
pub fn write_launcher(launcher: &Path) {
    fs::write(launcher, FIXTURE_LAUNCHER).unwrap();
    fs::set_permissions(launcher, fs::Permissions::from_mode(0o700)).unwrap();
}

struct CrashHarness {
    journal: Journal,
    lease: OnceLock<Lease>,
}

impl ChildSessionObserver for CrashHarness {
    fn started(&self, _: u32) {}

    fn before_reap(&self, _: u32) -> Pin<Box<dyn Future<Output = ()> + Send + '_>> {
        panic!("startup recovery must have no live observer from the dead service");
    }

    fn record_anchor(&self, leader: u32, anchor: u32) -> AnchorRecord<'_> {
        Box::pin(async move {
            let lease = self
                .journal
                .record(leader, anchor)
                .await
                .map_err(io::Error::other)?;
            assert!(self.lease.set(lease).is_ok());
            Ok(())
        })
    }
}

pub async fn await_counter(path: &Path, min: usize) -> Vec<u32> {
    tokio::time::timeout(Duration::from_secs(6), async {
        loop {
            let lines: Vec<u32> = fs::read_to_string(path)
                .unwrap_or_default()
                .lines()
                .filter_map(|line| line.parse().ok())
                .collect();
            if lines.len() >= min {
                return lines;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap()
}

pub struct OrphanedRun {
    pub directory: PathBuf,
    pub sid: u32,
    pub worker: u32,
    pub detached: u32,
    pub anchor: u32,
    pub record: PathBuf,
    pub proof: String,
    pub writes_before_quit: usize,
}

async fn orphan_run(directory: &Path, launcher: &Path, journal: &Journal) -> OrphanedRun {
    fs::create_dir(directory).unwrap();
    let observer = Arc::new(CrashHarness {
        journal: journal.clone(),
        lease: OnceLock::new(),
    });
    let session = ChildSession::with_anchor(observer.clone(), launcher.to_owned());
    let mut provider = cli_discovery::session_command("python3", Some(&session));
    provider
        .args(["-c", WORKERS])
        .arg(directory)
        .arg("provider")
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap())
        .env("OWNED_FIXTURE_ENV", "fixture=provider")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true);
    let mut leader = session.spawn(provider).await.unwrap();
    let sid = leader.id().unwrap();
    let lease = observer.lease.get().unwrap();
    let anchor = lease.anchor.anchor_pid() as u32;
    let record = file(&journal.directory, lease.id);
    let proof = fs::read_to_string(&record).unwrap();

    let mut stdout = BufReader::new(leader.stdout.take().unwrap());
    let mut worker = String::new();
    tokio::time::timeout(Duration::from_secs(3), stdout.read_line(&mut worker))
        .await
        .unwrap()
        .unwrap();
    let [worker, detached]: [u32; 2] = worker
        .split_whitespace()
        .map(|pid| pid.parse().unwrap())
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let owned_count = directory.join("owned");
    assert_eq!(await_counter(&owned_count, 1).await[0], sid);
    await_counter(&directory.join("detached"), 1).await;

    leader
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"exit\n")
        .await
        .unwrap();
    // Reap the leader without invoking the original service's cleanup.
    assert!(leader.wait().await.unwrap().success());
    assert!(start_time(sid).await.is_none());
    assert!(start_time(worker).await.is_some());
    let writes_before_quit = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let parents = await_counter(&owned_count, 1).await;
            if parents.last().is_some_and(|&parent| parent != sid) {
                return parents.len();
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    OrphanedRun {
        directory: directory.to_owned(),
        sid,
        worker,
        detached,
        anchor,
        record,
        proof,
        writes_before_quit,
    }
}
