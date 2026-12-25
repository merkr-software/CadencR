//! Which processes a port scan has to inspect.
//!
//! A listening socket reaches a feature only through its process chain: a
//! live terminal or agent above it, or a process of that chain running inside
//! a feature worktree (see [`super::attribution`]). Both signals are cheap to
//! read for every process — one kernel call each — whereas listing sockets
//! means running `lsof`, tens of milliseconds of CPU per sweep. So the scan
//! first picks the processes those signals single out and lists sockets for
//! them alone, and skips `lsof` entirely when there are none: no feature has a
//! terminal, an agent or a process in its worktree.

use std::collections::{HashMap, HashSet};

use super::attribution::{ancestry, FeatureDir, ProcessRoots};

/// Every pid whose sockets [`super::attribution::attribute`] could claim,
/// sorted: a live root or a process inside a feature worktree is on its chain.
/// Exactly the processes the attribution rules can reach, so restricting the
/// socket listing to them changes no result.
pub(super) fn candidate_pids(
    parents: &HashMap<i32, i32>,
    roots: &ProcessRoots,
    cwds: &HashMap<i32, String>,
    feature_dirs: &[FeatureDir],
    service_pid: i32,
) -> Vec<i32> {
    let dirs = DirIndex::new(feature_dirs);
    let known = || parents.keys().chain(roots.keys()).copied();
    let marked: HashSet<i32> = known()
        .filter(|pid| {
            roots.contains_key(pid) || cwds.get(pid).is_some_and(|cwd| dirs.contains(cwd))
        })
        .collect();
    if marked.is_empty() {
        return Vec::new();
    }
    let mut candidates: Vec<i32> = known()
        .filter(|pid| {
            ancestry(*pid, parents, service_pid)
                .iter()
                .any(|link| marked.contains(link))
        })
        .collect();
    candidates.sort_unstable();
    candidates.dedup();
    candidates
}

/// Feature worktree directories, matched the way the attribution's directory
/// pass matches them: a path is the directory itself or lies below it.
struct DirIndex<'a>(HashSet<&'a str>);

impl<'a> DirIndex<'a> {
    fn new(feature_dirs: &'a [FeatureDir]) -> Self {
        Self(
            feature_dirs
                .iter()
                .map(|dir| dir.path.trim_end_matches('/'))
                .filter(|path| !path.is_empty())
                .collect(),
        )
    }

    /// One lookup per ancestor directory of `path`, however many worktrees
    /// there are.
    fn contains(&self, path: &str) -> bool {
        self.0.contains(path)
            || path
                .match_indices('/')
                .any(|(end, _)| end > 0 && self.0.contains(&path[..end]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agents::provider_processes::ProviderProcesses;
    use crate::domain::ports::attribution::{attribute, resolve};
    use crate::domain::ports::models::PortSource;
    use crate::domain::ports::scan::ListenSocket;

    const SERVICE: i32 = 100;

    fn dir(feature_id: i64, path: &str) -> FeatureDir {
        FeatureDir {
            feature_id,
            path: path.into(),
        }
    }

    fn cwds(entries: &[(i32, &str)]) -> HashMap<i32, String> {
        entries
            .iter()
            .map(|(pid, cwd)| (*pid, (*cwd).to_string()))
            .collect()
    }

    #[test]
    fn nothing_to_inspect_without_a_root_or_a_process_in_a_worktree() {
        // Servers run on the machine, none under a terminal, an agent or a worktree.
        let parents = HashMap::from([(300, 1), (400, 300), (500, 1)]);
        let processes = cwds(&[
            (300, "/repo"),
            (400, "/repo/web"),
            (500, "/w/feature-a-old"),
        ]);

        let candidates = candidate_pids(
            &parents,
            &ProcessRoots::new(),
            &processes,
            &[dir(7, "/w/feature-a")],
            SERVICE,
        );

        assert!(candidates.is_empty(), "{candidates:?}");
    }

    #[test]
    fn a_root_brings_its_descendants_and_nothing_else() {
        // service(100) -> shell(200) -> npm(300) -> node(400); 500 is unrelated.
        let parents = HashMap::from([(200, SERVICE), (300, 200), (400, 300), (500, 1)]);
        let roots = ProcessRoots::from([(200, (42, PortSource::Terminal))]);

        let candidates = candidate_pids(&parents, &roots, &HashMap::new(), &[], SERVICE);

        assert_eq!(candidates, vec![200, 300, 400]);
    }

    #[test]
    fn a_process_in_a_worktree_brings_its_descendants() {
        // An orphaned server tree reparented to init, started inside the
        // worktree (or one of its subdirectories) and chdir'd out below.
        let parents = HashMap::from([(300, 1), (400, 300), (500, 1), (600, 1)]);
        let processes = cwds(&[
            (300, "/w/feature-a/packages/web"),
            (400, "/tmp"),
            (500, "/w/feature-ab"),
            (600, "/w/feature-a"),
        ]);

        let candidates = candidate_pids(
            &parents,
            &ProcessRoots::new(),
            &processes,
            &[dir(7, "/w/feature-a/")],
            SERVICE,
        );

        assert_eq!(candidates, vec![300, 400, 600]);
    }

    #[test]
    fn the_service_never_makes_a_candidate() {
        // The service itself runs in a worktree: its own children are only
        // candidates through a root, as attribution stops at the service.
        let parents = HashMap::from([(SERVICE, 50), (50, 1), (200, SERVICE)]);
        let processes = cwds(&[(SERVICE, "/w/feature-a"), (50, "/elsewhere")]);

        let candidates = candidate_pids(
            &parents,
            &ProcessRoots::new(),
            &processes,
            &[dir(7, "/w/feature-a")],
            SERVICE,
        );

        assert!(candidates.is_empty(), "{candidates:?}");
    }

    #[test]
    fn listing_only_candidates_attributes_the_same_ports() {
        // A terminal's server (300), an orphan in a worktree with a child that
        // chdir'd out (500), a server in a shared project root (600), a server
        // under an agent-less service child running in a worktree (750), and
        // a process the table missed (800).
        let parents = HashMap::from([
            (200, SERVICE),
            (300, 200),
            (400, 1),
            (500, 400),
            (600, 1),
            (700, SERVICE),
            (750, 700),
        ]);
        let roots = ProcessRoots::from([(200, (42, PortSource::Terminal))]);
        let processes = cwds(&[
            (400, "/w/feature-a"),
            (500, "/tmp"),
            (600, "/repo"),
            (750, "/w/feature-b/src"),
        ]);
        let dirs = [dir(7, "/w/feature-a"), dir(8, "/w/feature-b")];
        let sockets: Vec<ListenSocket> = [300, 500, 600, 750, 800]
            .map(|pid| ListenSocket {
                pid,
                command: "node".into(),
                port: u16::try_from(pid).unwrap() + 3000,
            })
            .to_vec();
        let attribute_all = |sockets: &[ListenSocket]| {
            let resolved = resolve(
                sockets,
                &parents,
                &roots,
                &ProviderProcesses::new(),
                SERVICE,
            );
            attribute(resolved, &processes, &dirs)
        };

        let candidates = candidate_pids(&parents, &roots, &processes, &dirs, SERVICE);
        let listed: Vec<ListenSocket> = sockets
            .iter()
            .filter(|socket| candidates.contains(&socket.pid))
            .cloned()
            .collect();

        let everything = attribute_all(&sockets);
        assert_eq!(everything.len(), 3, "{everything:?}");
        assert_eq!(attribute_all(&listed), everything);
        assert_eq!(listed.len(), 3, "{listed:?}");
    }

    #[test]
    fn a_root_missing_from_the_process_table_is_still_inspected() {
        // The table was read before the agent started.
        let roots = ProcessRoots::from([(700, (42, PortSource::Agent))]);

        let candidates = candidate_pids(&HashMap::new(), &roots, &HashMap::new(), &[], SERVICE);

        assert_eq!(candidates, vec![700]);
    }
}
