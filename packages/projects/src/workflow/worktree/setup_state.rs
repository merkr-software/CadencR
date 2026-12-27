//! Atomic persistence for the terminal state and transcript of worktree setup.

use sqlx::{Sqlite, SqlitePool, Transaction};

use super::setup_run::{now_ms, recorded_run, SetupRun, SETUP_RUN_SETTING};
use crate::features::repository::upsert_feature_setting;

pub(super) enum SetupState<'a> {
    Running {
        run: &'a SetupRun,
    },
    /// The project has no setup commands: no run to record.
    NothingToRun,
    Ready {
        log: &'a str,
    },
    Error {
        error: &'a str,
        log: &'a str,
    },
}

impl<'a> SetupState<'a> {
    fn values(&self) -> (&'static str, &'a str, &'a str) {
        match self {
            Self::Running { .. } => ("setup_running", "", ""),
            Self::NothingToRun => ("ready", "", ""),
            Self::Ready { log } => ("ready", "", log),
            Self::Error { error, log } => ("setup_error", error, log),
        }
    }
}

pub(super) async fn persist_setup_state(
    pool: &SqlitePool,
    feature_id: i64,
    state: SetupState<'_>,
) -> Result<(), String> {
    let (step, error, log) = state.values();
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| format!("Failed to begin worktree setup state update: {error}"))?;
    for (key, value) in [
        ("worktree_setup_step", step),
        ("worktree_setup_error", error),
        ("worktree_setup_log", log),
    ] {
        upsert_feature_setting(&mut *transaction, feature_id, key, value)
            .await
            .map_err(|error| format!("Failed to persist worktree setup state: {error}"))?;
    }
    record_run(&mut transaction, feature_id, &state)
        .await
        .map_err(|error| format!("Failed to persist the worktree setup run: {error}"))?;
    transaction
        .commit()
        .await
        .map_err(|error| format!("Failed to commit worktree setup state: {error}"))
}

/// Keep the run's record in step with the state: written as it starts, closed
/// as it ends, dropped when there is nothing to run.
async fn record_run(
    transaction: &mut Transaction<'_, Sqlite>,
    feature_id: i64,
    state: &SetupState<'_>,
) -> Result<(), String> {
    let run = match state {
        SetupState::Running { run } => (*run).clone(),
        SetupState::Ready { log } | SetupState::Error { log, .. } => {
            let Some(mut run) = recorded_run(&mut **transaction, feature_id).await? else {
                return Ok(());
            };
            run.ended_at_ms.get_or_insert_with(now_ms);
            run.follow(log);
            run
        }
        SetupState::NothingToRun => {
            sqlx::query("DELETE FROM feature_settings WHERE feature_id = ? AND key = ?")
                .bind(feature_id)
                .bind(SETUP_RUN_SETTING)
                .execute(&mut **transaction)
                .await
                .map_err(|error| error.to_string())?;
            return Ok(());
        }
    };
    let json = serde_json::to_string(&run).map_err(|error| error.to_string())?;
    upsert_feature_setting(&mut **transaction, feature_id, SETUP_RUN_SETTING, &json)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn persists_step_error_and_log_together() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, \
             PRIMARY KEY (feature_id, key))",
        )
        .execute(&pool)
        .await
        .unwrap();

        persist_setup_state(
            &pool,
            3,
            SetupState::Error {
                error: "interrupted",
                log: "partial output",
            },
        )
        .await
        .unwrap();

        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT key, value FROM feature_settings WHERE feature_id = 3 ORDER BY key",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows,
            vec![
                (
                    "worktree_setup_error".to_string(),
                    "interrupted".to_string()
                ),
                (
                    "worktree_setup_log".to_string(),
                    "partial output".to_string()
                ),
                ("worktree_setup_step".to_string(), "setup_error".to_string()),
            ]
        );
    }

    #[tokio::test]
    async fn failed_field_update_rolls_back_the_entire_state() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (
                feature_id INTEGER, key TEXT, value TEXT,
                PRIMARY KEY (feature_id, key),
                CHECK (key != 'worktree_setup_log' OR value != 'rejected log'))",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (key, value) in [
            ("worktree_setup_step", "setup_running"),
            ("worktree_setup_error", ""),
            ("worktree_setup_log", "partial"),
        ] {
            upsert_feature_setting(&pool, 3, key, value).await.unwrap();
        }

        assert!(persist_setup_state(
            &pool,
            3,
            SetupState::Error {
                error: "interrupted",
                log: "rejected log",
            },
        )
        .await
        .is_err());

        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT key, value FROM feature_settings WHERE feature_id = 3 ORDER BY key",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(
            rows,
            vec![
                ("worktree_setup_error".to_string(), "".to_string()),
                ("worktree_setup_log".to_string(), "partial".to_string()),
                (
                    "worktree_setup_step".to_string(),
                    "setup_running".to_string()
                ),
            ]
        );
    }

    /// The run is told apart from its state: its commands and start are kept
    /// once it ends, and a project left without commands keeps no old run.
    #[tokio::test]
    async fn records_the_run_from_its_start_to_its_end() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE feature_settings (feature_id INTEGER, key TEXT, value TEXT, \
             PRIMARY KEY (feature_id, key))",
        )
        .execute(&pool)
        .await
        .unwrap();
        let run = SetupRun::starting("nvm use\n\npnpm install\n");
        assert_eq!(run.commands, ["nvm use", "pnpm install"]);

        persist_setup_state(&pool, 3, SetupState::Running { run: &run })
            .await
            .unwrap();
        assert_eq!(recorded_run(&pool, 3).await.unwrap(), Some(run.clone()));

        let error = SetupState::Error {
            error: "exited with status 1",
            log: "$ nvm use\n$ pnpm install\nboom",
        };
        persist_setup_state(&pool, 3, error).await.unwrap();
        let ended = recorded_run(&pool, 3).await.unwrap().unwrap();
        assert_eq!(ended.commands, run.commands);
        assert_eq!(ended.reached, Some(1));
        assert!(ended.ended_at_ms.unwrap() >= run.started_at_ms);

        persist_setup_state(&pool, 3, SetupState::NothingToRun)
            .await
            .unwrap();
        assert_eq!(recorded_run(&pool, 3).await.unwrap(), None);
    }
}
