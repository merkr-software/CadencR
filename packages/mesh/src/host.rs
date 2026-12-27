//! What the mesh asks of the rest of the service, which it does not know:
//! the schedules whose runs it carries to another machine, and the routes
//! the remote listener serves.

use std::path::Path;

use async_trait::async_trait;

use crate::error::AppError;
use crate::shared::security::RemoteContext;

/// One run of a schedule, as the launch queue holds it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScheduledLaunch<'a> {
    pub schedule_id: i64,
    pub launch_uuid: &'a str,
}

/// How the launch of a schedule's run ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LaunchOutcome {
    /// The conversation it opened there, and what went wrong after.
    Delivered {
        conversation_uuid: Option<String>,
        warning: Option<String>,
    },
    Failed {
        error: String,
    },
    /// Cancelled before it left, with the reason to show.
    Cancelled {
        reason: String,
    },
}

#[async_trait]
pub trait MeshHost: Send + Sync {
    /// Everything the remote listener serves to devices and machines, with
    /// `context` as its access rules and the app's pages from `renderer_dir`.
    fn remote_router(&self, renderer_dir: &Path, context: RemoteContext) -> axum::Router;

    /// Record `outcome` on the schedule's last run, unless a later run has
    /// replaced it.
    async fn scheduled_launch_ended(
        &self,
        launch: ScheduledLaunch<'_>,
        outcome: LaunchOutcome,
    ) -> Result<(), AppError>;

    /// `node_id` was unpaired: the schedules targeting it pause with a
    /// visible reason instead of running elsewhere.
    async fn pause_schedules_on(&self, node_id: &str) -> Result<(), AppError>;
}

#[cfg(any(test, feature = "test-support"))]
pub mod test_support {
    use super::*;

    /// A service without schedules, whose listener serves no route.
    pub struct QuietHost;

    #[async_trait]
    impl MeshHost for QuietHost {
        fn remote_router(&self, _renderer_dir: &Path, _context: RemoteContext) -> axum::Router {
            axum::Router::new()
        }

        async fn scheduled_launch_ended(
            &self,
            _launch: ScheduledLaunch<'_>,
            _outcome: LaunchOutcome,
        ) -> Result<(), AppError> {
            Ok(())
        }

        async fn pause_schedules_on(&self, _node_id: &str) -> Result<(), AppError> {
            Ok(())
        }
    }
}
