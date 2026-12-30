//! Conservative shell working-directory state tracking across `&&`, `||`, `;`,
//! control-flow blocks (`if`/`while`/`for`/`case`), `pushd`/`popd`, pipelines,
//! and subshells.

use std::path::{Path, PathBuf};

use super::paths::{apply_cd, PathEnv};
use super::shell::{is_env_assignment, ChainOp};

const MAX_CWD_STATES: usize = 8;

#[derive(Debug, Clone, Default)]
struct CwdSet {
    states: Vec<(PathBuf, PathBuf)>,
    unknown: bool,
}

impl CwdSet {
    fn single(cwd: PathBuf, prev_cwd: PathBuf, unknown: bool) -> Self {
        Self {
            states: vec![(cwd, prev_cwd)],
            unknown,
        }
    }

    fn push_ref(&mut self, state: &(PathBuf, PathBuf)) {
        if self.states.contains(state) {
            return;
        }
        if self.states.len() >= MAX_CWD_STATES {
            self.unknown = true;
            return;
        }
        self.states.push(state.clone());
    }

    fn push(&mut self, state: (PathBuf, PathBuf)) {
        if self.states.contains(&state) {
            return;
        }
        if self.states.len() >= MAX_CWD_STATES {
            self.unknown = true;
            return;
        }
        self.states.push(state);
    }

    fn extend_from(&mut self, other: &Self) {
        if other.unknown {
            self.unknown = true;
        }
        for state in &other.states {
            self.push_ref(state);
        }
    }
}

/// Tracks the set of working directories `(cwd, prev_cwd)` reachable at the
/// current point in shell execution.
#[derive(Debug, Clone)]
pub(super) struct CwdTracker {
    current: CwdSet,
    on_and_fail: CwdSet,
    on_or_success: CwdSet,
    dir_stack: Vec<PathBuf>,
    control_depth: usize,
}

impl CwdTracker {
    pub(super) fn new(initial_cwd: &Path, unknown: bool) -> Self {
        Self::from_frame(initial_cwd, initial_cwd, unknown)
    }

    pub(super) fn from_frame(cwd: &Path, prev_cwd: &Path, unknown: bool) -> Self {
        Self {
            current: CwdSet::single(cwd.to_path_buf(), prev_cwd.to_path_buf(), unknown),
            on_and_fail: CwdSet::default(),
            on_or_success: CwdSet::default(),
            dir_stack: Vec::new(),
            control_depth: 0,
        }
    }

    /// Snapshot reachable states for an isolated subshell (`(...)`, `$(...)`,
    /// `sh -c`, etc.) whose `cd` commands cannot leak back to the parent shell.
    pub(super) fn snapshot_subshell(&self) -> Self {
        Self {
            current: self.current.clone(),
            on_and_fail: CwdSet::default(),
            on_or_success: CwdSet::default(),
            dir_stack: self.dir_stack.clone(),
            control_depth: 0,
        }
    }

    pub(super) fn states(&self) -> &[(PathBuf, PathBuf)] {
        &self.current.states
    }

    pub(super) fn is_unknown(&self) -> bool {
        self.current.unknown
    }

    /// Return deduplicated `cwd` paths across current reachable states.
    pub(super) fn unique_cwds(&self) -> Vec<&Path> {
        let mut out: Vec<&Path> = Vec::with_capacity(self.current.states.len());
        for (cwd, _) in &self.current.states {
            if !out.contains(&cwd.as_path()) {
                out.push(cwd.as_path());
            }
        }
        out
    }

    /// Track shell control-flow block nesting using only leading command-position
    /// shell keywords (never ordinary command arguments like `echo if`).
    pub(super) fn observe_leading_keywords(&mut self, words: &[String]) {
        for word in words {
            if is_env_assignment(word) {
                continue;
            }
            match word.as_str() {
                "if" | "while" | "until" | "for" | "case" => {
                    self.control_depth = self.control_depth.saturating_add(1);
                }
                "fi" | "done" | "esac" => {
                    self.control_depth = self.control_depth.saturating_sub(1);
                }
                "!" | "{" | "then" | "else" | "elif" | "do" | "coproc" => {}
                _ => break,
            }
        }
    }

    /// Record that a command executed and may fail (branching into `||` or `;`).
    pub(super) fn note_fallible(&mut self) {
        self.on_and_fail.extend_from(&self.current);
    }

    /// Apply a `cd` or `pushd` transition. When `in_pipeline` or inside a control
    /// block, the destination is unioned with existing reachable directories.
    pub(super) fn apply_cd(
        &mut self,
        dest: Option<&str>,
        is_pushd: bool,
        in_pipeline: bool,
        env: &PathEnv,
    ) {
        // `cd` to a directory that is there does not fail.
        let succeeds = !self.current.unknown
            && self.current.states.iter().all(|(cwd, prev)| {
                apply_cd(dest, cwd, prev, env).is_some_and(|target| target.is_dir())
            });
        if !succeeds {
            self.note_fallible();
        }
        if is_pushd && !in_pipeline {
            if let Some((cwd, _)) = self.current.states.first() {
                if self.dir_stack.len() < MAX_CWD_STATES {
                    self.dir_stack.push(cwd.clone());
                }
            }
        }
        let mut next = CwdSet {
            states: Vec::new(),
            unknown: self.current.unknown,
        };
        for (cwd, prev) in &self.current.states {
            match apply_cd(dest, cwd, prev, env) {
                Some(target) => next.push((target, cwd.clone())),
                None => {
                    next.unknown = true;
                    next.push((cwd.clone(), prev.clone()));
                }
            }
        }
        if in_pipeline || self.control_depth > 0 {
            self.current.extend_from(&next);
        } else {
            self.current = next;
        }
    }

    /// Apply a `popd` transition, restoring the pushed directory (or marking
    /// `unknown` conservatively when the directory stack is empty/ambiguous).
    pub(super) fn apply_popd(&mut self, in_pipeline: bool) {
        self.note_fallible();
        let Some(popped) = (!in_pipeline).then(|| self.dir_stack.pop()).flatten() else {
            self.current.unknown = true;
            return;
        };
        let mut next = CwdSet {
            states: Vec::new(),
            unknown: self.current.unknown,
        };
        for (cwd, _) in &self.current.states {
            next.push((popped.clone(), cwd.clone()));
        }
        if self.control_depth > 0 {
            self.current.extend_from(&next);
        } else {
            self.current = next;
        }
    }

    /// Merge reachable states from an in-shell `eval` body into this tracker.
    pub(super) fn merge_eval(&mut self, eval_tracker: &Self) {
        self.note_fallible();
        self.current.extend_from(&eval_tracker.current);
    }

    /// Advance working-directory reachability across a chain separator.
    pub(super) fn advance(&mut self, op: ChainOp) {
        match op {
            ChainOp::And => {
                // POSIX `A || B && C` is `(A || B) && C`: a branch that succeeded
                // before `||` skipped `B` and still enters `&& C`.
                let or_ok = std::mem::take(&mut self.on_or_success);
                self.current.extend_from(&or_ok);
            }
            ChainOp::Or => {
                self.on_or_success.extend_from(&self.current);
                self.current = std::mem::take(&mut self.on_and_fail);
                if self.current.states.is_empty() {
                    self.current.extend_from(&self.on_or_success);
                }
            }
            ChainOp::Seq => {
                let fail = std::mem::take(&mut self.on_and_fail);
                let or_ok = std::mem::take(&mut self.on_or_success);
                self.current.extend_from(&fail);
                self.current.extend_from(&or_ok);
            }
        }
    }
}
