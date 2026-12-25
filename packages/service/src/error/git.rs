//! Git refusals: git ran and declined the operation (dirty tree, conflict,
//! unknown branch, rejected push…). Its stderr is git's message *to the user*
//! — paths redacted or home-scrubbed by `shared::git_cli` — so it is
//! returned verbatim with a 4xx status and a stable code. Failures to run git
//! at all (spawn, PTY, unexpected output) stay `AppError::GitCommandError`
//! and are masked as 500s.
//!
//! The specific codes are recognized from git's English wording. Captured git
//! always prints it: `shared::git_cli::git_command` forces untranslated
//! messages whatever the user's locale. Any wording not listed here still
//! lands on the generic `GIT_COMMAND_FAILED` with its message, never on a
//! masked 500.
//!
//! Both kinds of failure remember the code that ran git ([`Origin`]) and,
//! when they came from a git command, its curated [`GitSubcommand`]: the only
//! context telemetry receives.

use std::fmt;

use axum::http::StatusCode;

use super::{Detail, Origin};
use crate::shared::diagnostics::GitSubcommand;

/// Why git refused the operation. Classification is a best-effort refinement
/// of the always-available [`GitFailureKind::CommandFailed`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitFailureKind {
    /// The working directory is not (or no longer) inside a git repository.
    NotARepository,
    /// Git refuses a repository another user owns until it is listed in
    /// `safe.directory`; git's message says how.
    UnsafeRepository,
    /// A merge, rebase, cherry-pick or stash apply stopped on conflicts.
    MergeConflict,
    /// Local changes would be overwritten (checkout, merge, pull, rebase).
    LocalChangesConflict,
    /// The remote refused the pushed refs (non-fast-forward, hook…).
    PushRejected,
    /// Another git process holds a repository lock file.
    RepositoryLocked,
    /// The branch is checked out in another worktree.
    BranchInUse,
    /// A branch, tag, worktree path or destination already exists.
    AlreadyExists,
    /// A branch, revision or remote ref could not be resolved.
    RefNotFound,
    /// Any other refusal; the message is still git's own.
    CommandFailed,
}

/// Lowercased fragments of git's English messages, checked in order: the
/// first matching kind wins, so the more specific signatures come first.
const SIGNATURES: &[(GitFailureKind, &[&str])] = &[
    (
        GitFailureKind::MergeConflict,
        &[
            "conflict (",
            "automatic merge failed",
            "merge conflict in",
            "could not apply",
            "resolve your current index first",
            "you have not concluded your merge",
            "unmerged files",
            "needs merge",
        ],
    ),
    (
        GitFailureKind::LocalChangesConflict,
        &[
            "would be overwritten by",
            "please commit your changes or stash them",
            "you have unstaged changes",
            "your index contains uncommitted changes",
        ],
    ),
    (
        GitFailureKind::PushRejected,
        &[
            "[rejected]",
            "[remote rejected]",
            "updates were rejected",
            "failed to push some refs",
        ],
    ),
    (
        GitFailureKind::RepositoryLocked,
        &[
            ".lock': file exists",
            "another git process seems to be running",
        ],
    ),
    (
        GitFailureKind::BranchInUse,
        &[
            "is already checked out at",
            "is already used by worktree at",
        ],
    ),
    (GitFailureKind::AlreadyExists, &["already exists"]),
    (
        GitFailureKind::RefNotFound,
        &[
            "did not match any file(s) known to git",
            "unknown revision",
            "not a valid object name",
            "couldn't find remote ref",
            "invalid reference:",
            "bad revision",
            "not something we can merge",
        ],
    ),
    // Last: the classified text can quote other text (a rebase prints the
    // subject of the commit it could not apply; `git_output_error` adds
    // stdout), so these must not shadow a more specific refusal that quotes
    // them. Only the "working directory is in no repository" forms: `not a git
    // repository: '<dir>'` means a `GIT_DIR` or worktree pointer went stale,
    // which may be Cadencr's doing and stays reported.
    (
        GitFailureKind::NotARepository,
        &[
            "not a git repository (or any of the parent directories)",
            // Discovery stopped at a filesystem boundary (`/home`, `/Volumes/X`).
            "not a git repository (or any parent up to mount point",
        ],
    ),
    (
        GitFailureKind::UnsafeRepository,
        &[
            "detected dubious ownership in repository",
            // Git 2.30.3 – 2.35.x and distribution backports.
            "unsafe repository (",
        ],
    ),
];

impl GitFailureKind {
    /// Recognize the refusal from git's (sanitized) output.
    pub fn classify(message: &str) -> Self {
        let lowered = message.to_lowercase();
        SIGNATURES
            .iter()
            .find(|(_, fragments)| fragments.iter().any(|f| lowered.contains(f)))
            .map_or(Self::CommandFailed, |(kind, _)| *kind)
    }

    pub fn status(self) -> StatusCode {
        match self {
            Self::MergeConflict
            | Self::LocalChangesConflict
            | Self::PushRejected
            | Self::RepositoryLocked
            | Self::BranchInUse
            | Self::AlreadyExists => StatusCode::CONFLICT,
            // 422 like any refusal git cannot act on; 404 would read as a
            // deleted resource and 403 as a refused credential.
            Self::NotARepository
            | Self::UnsafeRepository
            | Self::RefNotFound
            | Self::CommandFailed => StatusCode::UNPROCESSABLE_ENTITY,
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::NotARepository => "GIT_NOT_A_REPOSITORY",
            Self::UnsafeRepository => "GIT_UNSAFE_REPOSITORY",
            Self::MergeConflict => "GIT_MERGE_CONFLICT",
            Self::LocalChangesConflict => "GIT_LOCAL_CHANGES_CONFLICT",
            Self::PushRejected => "GIT_PUSH_REJECTED",
            Self::RepositoryLocked => "GIT_REPOSITORY_LOCKED",
            Self::BranchInUse => "GIT_BRANCH_IN_USE",
            Self::AlreadyExists => "GIT_ALREADY_EXISTS",
            Self::RefNotFound => "GIT_REF_NOT_FOUND",
            Self::CommandFailed => "GIT_COMMAND_FAILED",
        }
    }
}

/// A git refusal whose `message` is safe to show the user as-is.
#[derive(Debug, Clone)]
pub struct GitRejection {
    pub kind: GitFailureKind,
    pub message: String,
    pub origin: Origin,
    /// The refusing command's subcommand; `None` when no git command refused.
    pub subcommand: Option<GitSubcommand>,
}

impl GitRejection {
    /// Classify git's message. Callers must pass already sanitized text.
    #[track_caller]
    pub fn classify(message: impl Into<String>) -> Self {
        Self::classify_at(Origin::here(), None, message)
    }

    /// [`GitRejection::classify`] on behalf of the code at `origin`.
    pub(crate) fn classify_at(
        origin: Origin,
        subcommand: Option<GitSubcommand>,
        message: impl Into<String>,
    ) -> Self {
        let message = message.into();
        Self {
            kind: GitFailureKind::classify(&message),
            message,
            origin,
            subcommand,
        }
    }

    /// A refusal Cadencr recognized itself, before or instead of running git.
    #[track_caller]
    pub(crate) fn of_kind(kind: GitFailureKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            origin: Origin::here(),
            subcommand: None,
        }
    }
}

/// Git could not be run or produced unexpected output. Reads as its message;
/// the origin and subcommand only feed telemetry.
#[derive(Clone)]
pub struct GitCommandErrorDetail {
    detail: Detail,
    subcommand: Option<GitSubcommand>,
}

impl GitCommandErrorDetail {
    #[track_caller]
    pub fn new(message: impl Into<String>) -> Self {
        Self::at(Origin::here(), None, message)
    }

    /// A failure of the git command `subcommand` run for the code at `origin`.
    pub(crate) fn at(
        origin: Origin,
        subcommand: Option<GitSubcommand>,
        message: impl Into<String>,
    ) -> Self {
        Self {
            detail: Detail::at(origin, message),
            subcommand,
        }
    }

    /// Rewords the message while keeping its origin and subcommand.
    pub fn map(self, reword: impl FnOnce(String) -> String) -> Self {
        Self {
            detail: self.detail.map(reword),
            subcommand: self.subcommand,
        }
    }

    pub(crate) fn origin(&self) -> Origin {
        self.detail.origin()
    }

    pub(crate) fn subcommand(&self) -> Option<GitSubcommand> {
        self.subcommand
    }
}

impl fmt::Display for GitCommandErrorDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.detail, f)
    }
}

impl fmt::Debug for GitCommandErrorDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.detail, f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kind(message: &str) -> GitFailureKind {
        GitFailureKind::classify(message)
    }

    #[test]
    fn classifies_real_git_refusals() {
        let cases = [
            (
                "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/a.rs\nPlease commit your changes or stash them before you switch branches.\nAborting",
                GitFailureKind::LocalChangesConflict,
            ),
            (
                "error: The following untracked working tree files would be overwritten by merge:\n\tnew.txt",
                GitFailureKind::LocalChangesConflict,
            ),
            (
                "CONFLICT (content): Merge conflict in src/a.rs\nAutomatic merge failed; fix conflicts and then commit the result.",
                GitFailureKind::MergeConflict,
            ),
            (
                "error: could not apply 1a2b3c4... change",
                GitFailureKind::MergeConflict,
            ),
            (
                " ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'origin'",
                GitFailureKind::PushRejected,
            ),
            (
                "fatal: Unable to create '<path>/index.lock': File exists.\n\nAnother git process seems to be running in this repository",
                GitFailureKind::RepositoryLocked,
            ),
            (
                "fatal: 'feature' is already checked out at '~/repo-wt'",
                GitFailureKind::BranchInUse,
            ),
            (
                "fatal: a branch named 'feature' already exists",
                GitFailureKind::AlreadyExists,
            ),
            (
                "error: pathspec 'nope' did not match any file(s) known to git",
                GitFailureKind::RefNotFound,
            ),
            (
                "merge-tree: no-such-branch - not something we can merge",
                GitFailureKind::RefNotFound,
            ),
            (
                "fatal: ambiguous argument 'nope': unknown revision or path not in the working tree.",
                GitFailureKind::RefNotFound,
            ),
            (
                "fatal: couldn't find remote ref refs/heads/nope",
                GitFailureKind::RefNotFound,
            ),
            (
                "git status failed: fatal: not a git repository (or any of the parent directories): .git",
                GitFailureKind::NotARepository,
            ),
            (
                "fatal: not a git repository (or any parent up to mount point <path>)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).",
                GitFailureKind::NotARepository,
            ),
            (
                "fatal: detected dubious ownership in repository at '<path>'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory <path>",
                GitFailureKind::UnsafeRepository,
            ),
            (
                "fatal: unsafe repository ('<path>' is owned by someone else)\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory <path>",
                GitFailureKind::UnsafeRepository,
            ),
            // A commit subject quoting a repository refusal is still a conflict.
            (
                "error: could not apply abc1234... fix: not a git repository\nCONFLICT (content): Merge conflict in a",
                GitFailureKind::MergeConflict,
            ),
            (
                "git rebase main failed: error: could not apply abc1234... fix: not a git repository (or any of the parent directories)",
                GitFailureKind::MergeConflict,
            ),
        ];
        for (message, expected) in cases {
            assert_eq!(kind(message), expected, "{message}");
        }
    }

    #[test]
    fn unrecognized_or_localized_refusals_stay_generic() {
        for message in [
            "erreur : vos modifications locales seraient écrasées par l'extraction",
            "fatal : ni ceci ni aucun de ses répertoires parents n'est un dépôt git : .git",
            // A misconfigured remote is not the local repository missing.
            "fatal: 'origin' does not appear to be a git repository\nfatal: Could not read from remote repository.",
            // A stale `GIT_DIR` or worktree pointer may be Cadencr's doing
            // (Git 2.54 prints `(null)` for a `.git` file's missing target).
            "fatal: not a git repository: <path>",
            "fatal: not a git repository: '<path>'",
            "fatal: not a git repository: (null)",
            "error: bad signature 0x00000000\nfatal: index file corrupt",
        ] {
            assert_eq!(kind(message), GitFailureKind::CommandFailed, "{message}");
        }
    }

    /// Git's message, `safe.directory` hint included, is what the user sees.
    #[test]
    fn a_repository_refusal_keeps_git_message_verbatim() {
        let message = "fatal: detected dubious ownership in repository at '<path>'\nTo add an exception for this directory, call:\n\n\tgit config --global --add safe.directory <path>";
        let rejection = GitRejection::classify(message);
        assert_eq!(rejection.kind.code(), "GIT_UNSAFE_REPOSITORY");
        assert_eq!(rejection.message, message);
        assert_eq!(
            GitFailureKind::classify(
                "fatal: not a git repository (or any of the parent directories): .git"
            )
            .code(),
            "GIT_NOT_A_REPOSITORY"
        );
    }

    #[test]
    fn every_kind_is_a_client_error_with_a_git_code() {
        let kinds = [
            GitFailureKind::NotARepository,
            GitFailureKind::UnsafeRepository,
            GitFailureKind::MergeConflict,
            GitFailureKind::LocalChangesConflict,
            GitFailureKind::PushRejected,
            GitFailureKind::RepositoryLocked,
            GitFailureKind::BranchInUse,
            GitFailureKind::AlreadyExists,
            GitFailureKind::RefNotFound,
            GitFailureKind::CommandFailed,
        ];
        for kind in kinds {
            assert!(kind.status().is_client_error(), "{kind:?}");
            assert!(kind.code().starts_with("GIT_"), "{kind:?}");
        }
        let codes: std::collections::HashSet<_> = kinds.iter().map(|kind| kind.code()).collect();
        assert_eq!(codes.len(), kinds.len(), "codes are distinct");
        for kind in [
            GitFailureKind::NotARepository,
            GitFailureKind::UnsafeRepository,
        ] {
            assert_eq!(kind.status(), StatusCode::UNPROCESSABLE_ENTITY, "{kind:?}");
        }
    }
}
