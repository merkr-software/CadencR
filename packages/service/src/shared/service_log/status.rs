//! The state of this run's log file, as Settings → About shows it: a write
//! failure there is otherwise visible only on the service's stderr, which a
//! packaged app does not show while it runs.

use serde::Serialize;
use utoipa::ToSchema;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ServiceLogStatus {
    /// Lines are written to this file.
    Active { path: String },
    /// This run keeps no file; the console still has every line.
    Off { reason: ServiceLogOffReason },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ServiceLogOffReason {
    /// Startup has not opened it yet.
    Starting,
    /// Another Cadencr service writes the log in the same folder.
    InUse,
    /// Its folder or file could not be created or opened.
    OpenFailed,
    /// Writing, rotating or reopening it failed: it stopped for this run.
    WriteFailed,
    /// The service is stopping and closed it.
    Stopped,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wire_shape_names_the_state() {
        let active = ServiceLogStatus::Active {
            path: "/u/.cadencr/cache/logs/service.log".into(),
        };
        assert_eq!(
            serde_json::to_value(active).unwrap(),
            serde_json::json!({"state": "active", "path": "/u/.cadencr/cache/logs/service.log"})
        );
        let off = ServiceLogStatus::Off {
            reason: ServiceLogOffReason::WriteFailed,
        };
        assert_eq!(
            serde_json::to_value(off).unwrap(),
            serde_json::json!({"state": "off", "reason": "write_failed"})
        );
    }
}
