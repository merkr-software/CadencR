//! Pure mapping from the process tree to the conversation each process
//! belongs to.

use std::collections::{HashMap, HashSet};

use crate::domain::ports::attribution::{ancestry, deepest_dir, FeatureDir, ProcessRoots};
use crate::domain::ports::models::PortSource;

use super::models::ResourceSource;

/// The conversation a process belongs to, and what it is to it.
pub(super) type ProcessOwners = HashMap<i32, (i64, ResourceSource)>;

/// A process whose parent exited, with what is left to tell where it came from.
#[derive(Debug)]
pub(super) struct Orphan {
    pub pid: i32,
    /// The POSIX session it started in.
    pub session: Option<i32>,
    pub cwd: Option<String>,
}

/// Processes whose parent exited, which the system gave to one of the
/// service's own ancestors: init, or on Linux the session manager the app runs
/// under. Those ancestors and the service are not orphans.
///
/// Only orphans may be claimed by the directory they run in: a shell opened in
/// a worktree from another app runs there too, and is not Cadencr's.
pub(super) fn orphans(parents: &HashMap<i32, i32>, service_pid: i32) -> Vec<i32> {
    let mut adopters = HashSet::from([1]);
    if let Some(parent) = parents.get(&service_pid) {
        adopters.extend(ancestry(*parent, parents, service_pid));
    }
    parents
        .iter()
        .filter(|(pid, parent)| {
            adopters.contains(parent) && **pid != service_pid && !adopters.contains(pid)
        })
        .map(|(pid, _)| *pid)
        .collect()
}

/// Every process a conversation accounts for. The nearest claim above a
/// process wins, so a terminal keeps what runs in it. An orphan still in the
/// session of a live agent or terminal is theirs; any other one goes by its
/// directory.
pub(super) fn owners(
    parents: &HashMap<i32, i32>,
    roots: &ProcessRoots,
    orphans: &[Orphan],
    feature_dirs: &[FeatureDir],
    service_pid: i32,
) -> ProcessOwners {
    let mut claims: ProcessOwners = orphans
        .iter()
        .filter_map(|orphan| {
            let leader = orphan.session.and_then(|session| roots.get(&session));
            let started_by = leader.and_then(|(feature_id, source)| match source {
                PortSource::Agent => Some((*feature_id, ResourceSource::AgentChild)),
                PortSource::Terminal => Some((*feature_id, ResourceSource::Terminal)),
                PortSource::Workspace => None,
            });
            if let Some(owner) = started_by {
                return Some((orphan.pid, owner));
            }
            let dir = deepest_dir(orphan.cwd.as_deref()?, feature_dirs)?;
            Some((orphan.pid, (dir.feature_id, ResourceSource::Detached)))
        })
        .collect();
    claims.extend(roots.iter().map(|(pid, (feature_id, source))| {
        let source = match source {
            PortSource::Agent => ResourceSource::Agent,
            PortSource::Terminal => ResourceSource::Terminal,
            PortSource::Workspace => ResourceSource::Detached,
        };
        (*pid, (*feature_id, source))
    }));
    if claims.is_empty() {
        return claims;
    }
    parents
        .keys()
        .filter_map(|pid| {
            let (root, (feature_id, source)) = ancestry(*pid, parents, service_pid)
                .into_iter()
                .find_map(|link| Some((link, *claims.get(&link)?)))?;
            let source = match source {
                ResourceSource::Agent if root != *pid => ResourceSource::AgentChild,
                source => source,
            };
            Some((*pid, (feature_id, source)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SERVICE: i32 = 100;

    fn dirs() -> Vec<FeatureDir> {
        vec![FeatureDir {
            feature_id: 7,
            path: "/w/feature-a".into(),
        }]
    }

    #[test]
    fn an_agent_brings_everything_it_started() {
        // service(100) -> claude(200) -> zsh(300) -> cargo(400); 500 is unrelated.
        let parents = HashMap::from([(200, SERVICE), (300, 200), (400, 300), (500, 1)]);
        let roots = ProcessRoots::from([(200, (7, PortSource::Agent))]);

        let owners = owners(&parents, &roots, &[], &[], SERVICE);

        assert_eq!(
            owners,
            HashMap::from([
                (200, (7, ResourceSource::Agent)),
                (300, (7, ResourceSource::AgentChild)),
                (400, (7, ResourceSource::AgentChild)),
            ])
        );
    }

    #[test]
    fn a_terminal_keeps_the_processes_it_runs() {
        let parents = HashMap::from([(200, SERVICE), (300, 200)]);
        let roots = ProcessRoots::from([(200, (7, PortSource::Terminal))]);

        let owners = owners(&parents, &roots, &[], &[], SERVICE);

        assert_eq!(owners[&300], (7, ResourceSource::Terminal));
    }

    #[test]
    fn an_orphan_in_a_live_agents_session_is_the_agents() {
        // The anchor(300) the service keeps in the session of claude(200).
        let parents = HashMap::from([(200, SERVICE), (300, 1)]);
        let roots = ProcessRoots::from([(200, (7, PortSource::Agent))]);
        let anchor = Orphan {
            pid: 300,
            session: Some(200),
            cwd: Some("/w/feature-a".into()),
        };

        let owners = owners(&parents, &roots, &[anchor], &dirs(), SERVICE);

        assert_eq!(owners[&300], (7, ResourceSource::AgentChild));
    }

    #[test]
    fn an_orphan_in_a_live_terminals_session_is_the_terminals() {
        // `(vite &)` in the shell(200) of a conversation without a worktree.
        let parents = HashMap::from([(200, SERVICE), (300, 1)]);
        let roots = ProcessRoots::from([(200, (7, PortSource::Terminal))]);
        let vite = Orphan {
            pid: 300,
            session: Some(200),
            cwd: Some("/repo".into()),
        };

        let owners = owners(&parents, &roots, &[vite], &dirs(), SERVICE);

        assert_eq!(owners[&300], (7, ResourceSource::Terminal));
    }

    #[test]
    fn an_orphan_left_in_a_worktree_belongs_to_its_conversation() {
        // vite(300) lost the shell that started it; its child chdir'd away.
        let parents = HashMap::from([(300, 1), (400, 300)]);
        let vite = Orphan {
            pid: 300,
            session: Some(299),
            cwd: Some("/w/feature-a/web".into()),
        };

        let owners = owners(&parents, &ProcessRoots::new(), &[vite], &dirs(), SERVICE);

        assert_eq!(owners[&300], (7, ResourceSource::Detached));
        assert_eq!(owners[&400], (7, ResourceSource::Detached));
    }

    #[test]
    fn orphans_are_what_init_or_the_apps_own_ancestors_adopted() {
        // systemd --user(10) -> electron(50) -> service(100) -> git(200), and
        // electron's own helper(60). 300 and 301 are orphans, a shell(400)
        // under another app(20) is not.
        let parents = HashMap::from([
            (10, 1),
            (20, 1),
            (50, 10),
            (60, 50),
            (SERVICE, 50),
            (200, SERVICE),
            (300, 1),
            (301, 10),
            (400, 20),
        ]);

        let mut found = orphans(&parents, SERVICE);
        found.sort_unstable();

        assert_eq!(found, vec![20, 60, 300, 301]);
    }
}
