//! What projects and conversations need from the rest of the service.
//!
//! Archiving a conversation pauses its schedules, deleting one closes its
//! runtime, moving a project holds its conversations: work of domains this one
//! does not know. It asks for it here, and the service answers
//! (`app_state/projects_host.rs`).

use std::collections::{HashMap, HashSet};
use std::path::Path;

use async_trait::async_trait;
use sqlx::{Sqlite, Transaction};

use crate::error::AppError;

/// Why a conversation is no longer there to finish what it was asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gone {
    Archived,
    Deleted,
}

#[async_trait]
pub trait ProjectsHost: Send + Sync {
    /// Pause the schedules aimed at conversations being archived, inside the
    /// archive's own transaction: neither happens without the other. Returns
    /// the schedules paused, for [`Self::schedules_paused`] once committed.
    async fn pause_schedules(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        feature_ids: &[i64],
    ) -> Result<Vec<i64>, AppError>;

    /// Cancel the replies conversations being archived owe, or are owed,
    /// inside the archive's own transaction: none can wake them later.
    async fn cancel_replies(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        feature_ids: &[i64],
    ) -> Result<(), AppError>;

    /// Tell the clients these schedules are paused.
    fn schedules_paused(&self, schedule_ids: &[i64]);

    /// Tell the agents waiting for these conversations' work that it will not
    /// come. Before a delete, while the rows still name them.
    async fn settle_gone_workers(&self, feature_ids: &[i64], gone: Gone) -> Result<(), AppError>;

    /// The custom tabs of these conversations are gone, with their backends.
    fn release_tabs(&self, feature_ids: &[i64]);

    /// Close the conversation's shells; how many were open.
    fn close_terminals(&self, feature_id: i64) -> usize;

    /// The shells running a command, per conversation.
    fn running_terminals(&self) -> HashMap<i64, i64>;

    /// Stop the conversation's editor process, if it has one.
    async fn stop_editor(&self, feature_id: i64) -> Result<(), AppError>;

    /// Whether a desktop app, which holds the browser, can take calls.
    fn has_desktop(&self) -> bool;

    /// Close the conversation's browser tabs; how many were open, or `None`
    /// without a desktop app to ask.
    async fn close_browser_tabs(&self, feature_id: i64) -> Result<Option<u64>, String>;

    /// Close the runtime of a deleted conversation, or the one warmed for its
    /// first prompt. The error is what the runtime said on its way out.
    async fn retire_runtime(&self, feature_id: i64) -> Result<(), String>;

    /// Forget the live state kept for deleted conversations' sessions.
    async fn forget_sessions(&self, feature_ids: &[i64]) -> Result<(), AppError>;

    /// Show the conversation's new title to whoever has it open.
    async fn title_changed(&self, feature_id: i64, title: &str);

    /// Show the conversation's new label to whoever has it open.
    async fn label_changed(&self, feature_id: i64);

    /// Keep these conversations from running or starting while their project's
    /// folder moves. Refused, with the reason to show, while one is working.
    async fn hold_conversations(
        &self,
        feature_ids: &HashSet<i64>,
    ) -> Result<Box<dyn ConversationHold>, String>;

    /// The user added a project, by hand or by cloning it.
    fn project_added(&self);

    /// Share the machine this project now prefers with the user's others.
    async fn preferred_machine_changed(&self, project_id: i64) -> Result<(), AppError>;
}

/// Conversations kept still; dropped, they start again in the old folder.
#[async_trait]
pub trait ConversationHold: Send {
    /// Point them at `to` instead of any spelling of the old folder in `from`,
    /// then let them start again.
    async fn release_into(self: Box<Self>, from: &[&Path], to: &Path);
}

#[cfg(test)]
pub mod test_support {
    use std::sync::Arc;

    use sqlx::SqlitePool;

    use super::*;
    use crate::domain::git::state::GitState;
    use crate::domain::projects::state::{ProjectsContext, ProjectsState};

    /// A service where nothing else runs: no schedule, runtime, terminal or
    /// desktop app.
    pub struct QuietHost;

    #[async_trait]
    impl ProjectsHost for QuietHost {
        async fn pause_schedules(
            &self,
            _: &mut Transaction<'_, Sqlite>,
            _: &[i64],
        ) -> Result<Vec<i64>, AppError> {
            Ok(Vec::new())
        }

        async fn cancel_replies(
            &self,
            _: &mut Transaction<'_, Sqlite>,
            _: &[i64],
        ) -> Result<(), AppError> {
            Ok(())
        }

        fn schedules_paused(&self, _: &[i64]) {}

        async fn settle_gone_workers(&self, _: &[i64], _: Gone) -> Result<(), AppError> {
            Ok(())
        }

        fn release_tabs(&self, _: &[i64]) {}

        fn close_terminals(&self, _: i64) -> usize {
            0
        }

        fn running_terminals(&self) -> HashMap<i64, i64> {
            HashMap::new()
        }

        async fn stop_editor(&self, _: i64) -> Result<(), AppError> {
            Ok(())
        }

        fn has_desktop(&self) -> bool {
            false
        }

        async fn close_browser_tabs(&self, _: i64) -> Result<Option<u64>, String> {
            Ok(None)
        }

        async fn retire_runtime(&self, _: i64) -> Result<(), String> {
            Ok(())
        }

        async fn forget_sessions(&self, _: &[i64]) -> Result<(), AppError> {
            Ok(())
        }

        async fn title_changed(&self, _: i64, _: &str) {}

        async fn label_changed(&self, _: i64) {}

        async fn hold_conversations(
            &self,
            _: &HashSet<i64>,
        ) -> Result<Box<dyn ConversationHold>, String> {
            Ok(Box::new(QuietHold))
        }

        fn project_added(&self) {}

        async fn preferred_machine_changed(&self, _: i64) -> Result<(), AppError> {
            Ok(())
        }
    }

    impl ProjectsContext {
        /// The state around one database, in a service where nothing else runs.
        pub fn quiet(pool: SqlitePool) -> Self {
            let git = GitState::builder()
                .read_pool(pool.clone())
                .write_pool(pool.clone())
                .build();
            let state = ProjectsState::builder()
                .read_pool(pool.clone())
                .write_pool(pool)
                .git(git)
                .build();
            Self::new(state, Arc::new(QuietHost))
        }
    }

    struct QuietHold;

    #[async_trait]
    impl ConversationHold for QuietHold {
        async fn release_into(self: Box<Self>, _: &[&Path], _: &Path) {}
    }
}
