//! Real processes: `/bin/sh` stands in for a tunnel, as the store runs what it
//! is given (`exec.rs` is what refuses a shell).

use std::path::PathBuf;
use std::time::Duration;

use super::models::PluginPageProcessState as State;
use super::*;
use crate::domain::plugin_tabs::policy::Scope;
use crate::domain::plugin_tabs::test_support::{error_code, is_alive};
use crate::shared::test_processes::{wait_for_published_pid, KillOnDrop};

struct Page {
    store: ProcessStore,
    grants: GrantStore,
    principal: PluginPrincipal,
    dir: tempfile::TempDir,
}

fn page() -> Page {
    let grants = GrantStore::default();
    let principal = principal(&grants, "servers");
    Page {
        store: ProcessStore::default(),
        grants,
        principal,
        dir: tempfile::tempdir().unwrap(),
    }
}

fn principal(grants: &GrantStore, plugin_id: &str) -> PluginPrincipal {
    let grant = grants
        .mint(
            GrantRequest::builder()
                .plugin_id(plugin_id.into())
                .place(Place::Page)
                .scopes(vec![Scope::ProjectsRead])
                .permissions_hash("h".into())
                .build(),
        )
        .grant;
    PluginPrincipal::from(&grant)
}

impl Page {
    fn start(&self, script: &str) -> Result<PluginPageProcess, Failure> {
        self.store.start(
            &self.grants,
            &self.principal,
            CommandLine {
                program: "tunnel".into(),
                args: vec!["-c".into(), script.into()],
                executable: PathBuf::from("/bin/sh"),
                cwd: self.dir.path().canonicalize().unwrap(),
            },
        )
    }

    /// A tunnel with a child of its own, both waiting for ever, and the
    /// child's pid. Its output is written before the pid is published: a stop
    /// that follows cannot outrun it.
    async fn tunnel(&self) -> (PluginPageProcess, u32, KillOnDrop) {
        let pid_file = self.dir.path().join("child.pid");
        let cleanup = KillOnDrop::default().group_of_pid_in(&pid_file);
        let process = self
            .start("echo ready; sleep 600 & echo $! > child.tmp; mv child.tmp child.pid; wait")
            .ok()
            .expect("started");
        let child = wait_for_published_pid(&pid_file, Duration::from_secs(20))
            .await
            .expect("the child's pid");
        (process, child.try_into().unwrap(), cleanup)
    }

    fn only(&self) -> PluginPageProcess {
        let mut processes = self.store.list("servers");
        assert_eq!(processes.len(), 1);
        processes.remove(0)
    }

    async fn ended(&self) -> PluginPageProcess {
        for _ in 0..500 {
            let process = self.only();
            if process.state == State::Exited {
                return process;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("still running: {:?}", self.only());
    }
}

#[tokio::test]
async fn stopping_a_process_leaves_nothing_of_it() {
    let page = page();
    let (process, child, _cleanup) = page.tunnel().await;
    assert_eq!(page.only().state, State::Running);
    let mut changes = page.store.subscribe();
    let other = page
        .store
        .stop("other", &process.id, PluginPageProcessEnd::StoppedByPage)
        .await;
    assert_eq!(error_code(&other.unwrap_err()), "PLUGIN_PROCESS_NOT_FOUND");
    page.store
        .stop("servers", &process.id, PluginPageProcessEnd::StoppedByUser)
        .await
        .unwrap();
    assert!(!is_alive(process.pid) && !is_alive(child));
    let ended = page.only();
    assert_eq!(ended.state, State::Exited);
    assert_eq!(ended.end_reason, Some(PluginPageProcessEnd::StoppedByUser));
    assert_eq!(ended.output, ["ready"]);
    assert!(ended.ended_at.is_some());
    assert_eq!(changes.recv().await.unwrap().plugin_id, "servers");
    // Its page and the user may both ask.
    page.store
        .stop("servers", &process.id, PluginPageProcessEnd::StoppedByPage)
        .await
        .unwrap();
}

#[tokio::test]
async fn turning_the_page_off_stops_its_processes() {
    let page = page();
    let (process, child, _cleanup) = page.tunnel().await;
    // The page's own grant lapsing, or its window closing, changes nothing.
    page.grants.revoke_key(&page.principal.grant_key);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(page.only().state, State::Running);
    page.grants.revoke_page("servers");
    let ended = page.ended().await;
    assert_eq!(ended.end_reason, Some(PluginPageProcessEnd::Revoked));
    assert!(!is_alive(process.pid) && !is_alive(child));
}

#[tokio::test]
async fn a_page_turned_off_meanwhile_starts_nothing() {
    let page = page();
    page.grants.revoke_page("servers");
    let refused = page.start("sleep 600").expect_err("refused");
    assert_eq!(error_code(&refused.error), "PLUGIN_TOKEN_INVALID");
    assert!(page.store.list("servers").is_empty());
    assert_eq!(page.grants.len(), 0, "no grant is left behind");
}

#[tokio::test]
async fn a_process_that_ends_keeps_its_last_lines_and_frees_its_grant() {
    let page = page();
    page.start("echo out; echo err >&2; exit 3").ok().unwrap();
    let ended = page.ended().await;
    assert_eq!(ended.exit_code, Some(3));
    assert_eq!(ended.end_reason, Some(PluginPageProcessEnd::Exited));
    let mut output = ended.output;
    output.sort();
    assert_eq!(output, ["err", "out"]);
    for _ in 0..100 {
        if page.grants.len() == 1 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the process's grant is still there");
}

#[tokio::test]
async fn processes_are_bounded_and_quitting_stops_them_all() {
    let page = page();
    let started: Vec<_> = (0..MAX_RUNNING)
        .map(|_| page.start("sleep 600").ok().unwrap())
        .collect();
    let busy = page.start("sleep 600").err().unwrap();
    assert_eq!(error_code(&busy.error), "PLUGIN_EXEC_BUSY");
    // Another page has its own allowance.
    let neighbour = Page {
        store: page.store.clone(),
        principal: principal(&page.grants, "other"),
        grants: page.grants.clone(),
        dir: tempfile::tempdir().unwrap(),
    };
    neighbour.start("sleep 600").ok().unwrap();
    page.store.shutdown().await;
    assert!(started.iter().all(|process| !is_alive(process.pid)));
    for process in page.store.list("servers") {
        assert_eq!(process.end_reason, Some(PluginPageProcessEnd::Quit));
    }
    let late = page.start("sleep 600").err().unwrap();
    assert_eq!(error_code(&late.error), "PLUGIN_EXEC_FAILED");
}

#[tokio::test]
async fn a_stop_that_left_something_running_is_not_a_success() {
    let page = page();
    let started = page.start("sleep 600").ok().unwrap();
    let process = page.store.find("servers", &started.id).ok().unwrap();
    // What the supervisor records when the tree outlives the kill.
    process.end(PluginPageProcessEnd::StopFailed, None);
    let stopped = page
        .store
        .stop("servers", &started.id, PluginPageProcessEnd::StoppedByUser)
        .await;
    assert_eq!(error_code(&stopped.unwrap_err()), "PLUGIN_EXEC_FAILED");
    assert_eq!(
        page.only().end_reason,
        Some(PluginPageProcessEnd::StopFailed)
    );
    page.grants.revoke_page("servers");
    process.exited.cancelled().await;
    assert!(!is_alive(started.pid));
}

#[tokio::test]
async fn a_page_hears_of_its_own_processes_only() {
    let page = page();
    let own = page.store.subscribe_page("servers");
    let other = page.store.subscribe_page("other");
    page.start("echo out").ok().unwrap();
    page.ended().await;
    assert!(own.has_changed().unwrap());
    assert!(!other.has_changed().unwrap());
}

#[tokio::test]
async fn a_chatty_process_keeps_a_bounded_tail() {
    let page = page();
    page.start("i=0; while [ $i -lt 300 ]; do printf '%01000d\\n' $i; i=$((i+1)); done")
        .ok()
        .unwrap();
    let output = page.ended().await.output;
    assert!(output.iter().map(String::len).sum::<usize>() <= process::OUTPUT_BYTES);
    assert_eq!(output.len(), process::OUTPUT_BYTES / 1000);
    assert!(output.last().unwrap().ends_with("299"));
}

#[tokio::test]
async fn old_ended_processes_are_forgotten() {
    let page = page();
    let oldest = page.start("sleep 600").ok().unwrap();
    for _ in 0..MAX_ENDED + 3 {
        page.start("exit 0").ok().unwrap();
        while page
            .store
            .list("servers")
            .iter()
            .any(|one| one.state != State::Exited && one.id != oldest.id)
        {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
    assert_eq!(page.store.list("servers").len(), MAX_ENDED + 1);
    // Started first, ended last: still there to say how it ended.
    page.store
        .stop("servers", &oldest.id, PluginPageProcessEnd::StoppedByUser)
        .await
        .unwrap();
    let left = page.store.list("servers");
    assert_eq!(left.len(), MAX_ENDED);
    assert!(left.iter().any(|one| one.id == oldest.id));
}
