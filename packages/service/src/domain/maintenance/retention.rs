//! Compacts the tool messages of features archived longer than the retention
//! window.
//!
//! Archiving is how a finished feature leaves the sidebar, and nothing has ever
//! reclaimed what it left behind — on a real installation 1,092 archived
//! features still held their full transcripts. This pass compacts them once the
//! window has passed, and it is the only maintenance pass that gives anything
//! up, so it is the only one behind a setting.
//!
//! Two properties matter more than the bytes saved:
//!
//! - **A feature is never deleted.** Neither is a session, a message row, the
//!   conversation itself, or a tool call's arguments. An archived feature stays
//!   browsable, rewindable, and forkable — tool outputs inside it lose their
//!   inline images and get shorter. See [`compaction`] for exactly what that
//!   means. Rewind, fork and resume rebuild provider context from the
//!   provider's own history (Claude JSONL, Codex threads, OpenCode sessions),
//!   never from these rows, so the agent's context is unaffected.
//! - **What was removed stays visible.** Each rewrite sets
//!   `features.content_compacted_at` in the same transaction. Nothing clears
//!   it — not un-archiving, not new activity — and forks inherit it, so the
//!   desktop can say the conversation was compacted whenever it is opened.
//! - **Un-archiving cancels it.** `update_status` clears both `archived_at` and
//!   `compacted_at` when a feature leaves the archive, so restoring one before
//!   the window elapses leaves it untouched, and re-archiving restarts the
//!   clock rather than resuming an old one.
//! - **New thread activity restarts it.** An archived conversation can still
//!   receive a scheduled message. The migration trigger clears `compacted_at`,
//!   and the sweep requires the latest message to be older than the window.
//!
//! Progress is per-feature: `features.compacted_at` is stamped only after a
//! feature is fully walked, so an interrupted sweep re-does at most one feature
//! and the transform is idempotent anyway. Features walked under the earlier
//! Bash-only rules had that stamp cleared by migration `20261206173000`, so
//! the current rules reach them too.

mod policy;
mod queries;
mod runner;
mod store;
#[cfg(test)]
mod test_support;
mod walk;

pub use runner::{run, CleanupRun};

/// Number of archived features due under the currently persisted policy.
/// `None` means cleanup is disabled or the settings document is unreadable.
pub(super) async fn due_feature_count_if_enabled(
    pool: &sqlx::SqlitePool,
) -> Result<Option<u64>, sqlx::Error> {
    let Some(days) = policy::window_days() else {
        return Ok(None);
    };
    runner::due_feature_count(pool, days).await.map(Some)
}

#[cfg(test)]
use super::compaction;
#[cfg(test)]
use super::{StorageMaintenanceEvent, StorageMaintenanceTask};
#[cfg(test)]
use policy::{window_days, DEFAULT_DAYS};
#[cfg(test)]
use runner::{
    compact_feature, compact_feature_with_policy, run_for_test, run_for_test_with_policy,
};
#[cfg(test)]
use sqlx::SqlitePool;
#[cfg(test)]
use store::{stamp_compacted, store_compacted_if_eligible};
#[cfg(test)]
use walk::MESSAGE_BATCH;

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use cadencr_projects::host::test_support::QuietHost;

    const BASH_OUTPUT: compaction::ToolRow = compaction::ToolRow::Output {
        keep_diff: false,
        subagent: false,
    };

    static POLICY_CHECKS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    fn policy_changes_after_first_check(_: i64) -> bool {
        POLICY_CHECKS.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0
    }

    #[tokio::test]
    async fn compacts_a_feature_past_the_window_and_stamps_it() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;

        assert_eq!(run_without_events(&pool).await, 1);
        assert!(content_of(&pool, 1).await.len() < huge_output().len() / 5);
        assert!(compacted_at(&pool, 1).await.is_some());
    }

    #[tokio::test]
    async fn reports_progress_and_completion_around_a_due_sweep() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;
        let (events, mut receiver) = event_channel();

        assert_eq!(run_for_test(&pool, &events, DEFAULT_DAYS).await, 1);
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Started {
                task: StorageMaintenanceTask::Cleanup,
                completed: 0,
                total: 1,
            }
        );
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Progress {
                task: StorageMaintenanceTask::Cleanup,
                completed: 1,
                total: 1,
            }
        );
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Completed {
                task: StorageMaintenanceTask::Cleanup,
                completed: 1,
                total: 1,
            }
        );
    }

    #[tokio::test]
    async fn reports_policy_cancellation_instead_of_success() {
        POLICY_CHECKS.store(0, std::sync::atomic::Ordering::SeqCst);
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;
        let (events, mut receiver) = event_channel();

        assert_eq!(
            run_for_test_with_policy(
                &pool,
                &events,
                DEFAULT_DAYS,
                policy_changes_after_first_check
            )
            .await,
            0
        );
        assert!(matches!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Started { .. }
        ));
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Cancelled {
                task: StorageMaintenanceTask::Cleanup,
                completed: 0,
                total: 1,
            }
        );
    }

    #[tokio::test]
    async fn reports_a_sweep_that_cannot_list_due_features() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        let (events, mut receiver) = event_channel();

        assert_eq!(run_for_test(&pool, &events, DEFAULT_DAYS).await, 0);
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Failed {
                task: StorageMaintenanceTask::Cleanup,
                completed: 0,
                total: 0,
            }
        );
    }

    #[tokio::test]
    async fn failed_cleanup_does_not_report_the_feature_as_completed() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        sqlx::query(
            "CREATE TRIGGER reject_compaction_stamp BEFORE UPDATE OF compacted_at ON features
             BEGIN SELECT RAISE(FAIL, 'transient write failure'); END",
        )
        .execute(&pool)
        .await
        .unwrap();
        let (events, mut receiver) = event_channel();

        assert_eq!(run_for_test(&pool, &events, DEFAULT_DAYS).await, 0);
        assert!(matches!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Started { .. }
        ));
        assert!(matches!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Progress { .. }
        ));
        assert_eq!(
            receiver.recv().await.unwrap(),
            StorageMaintenanceEvent::Failed {
                task: StorageMaintenanceTask::Cleanup,
                completed: 0,
                total: 1,
            }
        );
    }

    #[tokio::test]
    async fn leaves_a_recently_archived_feature_alone() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 3).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;

        assert_eq!(run_without_events(&pool).await, 0);
        assert_eq!(content_of(&pool, 1).await, original);
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn recent_thread_activity_restarts_the_quiet_period() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;
        sqlx::query(
            "INSERT INTO agent_messages \
             (id, session_id, content, message_type, created_at) \
             VALUES (2, 1, 'scheduled follow-up', 'user_message', datetime('now'))",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(run_without_events(&pool).await, 0);
        assert_eq!(content_of(&pool, 1).await, original);
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn never_compacts_an_active_feature() {
        let pool = test_pool().await;
        sqlx::query("INSERT INTO features (id, status, archived_at) VALUES (1, 'active', NULL)")
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO agent_sessions (id, feature_id) VALUES (1, 1)")
            .execute(&pool)
            .await
            .unwrap();
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;

        assert_eq!(run_without_events(&pool).await, 0);
        assert_eq!(content_of(&pool, 1).await, original);
    }

    /// Un-archiving mid-sweep must stop the walk and leave no `compacted_at`
    /// behind — a stale stamp would exclude the feature from every later sweep.
    #[tokio::test]
    async fn stops_and_leaves_no_stamp_when_a_feature_is_un_archived_mid_sweep() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;

        // Simulate `update_status` running between the due-list snapshot and the
        // walk: the feature is active again by the time compaction reaches it.
        sqlx::query("UPDATE features SET status = 'active', archived_at = NULL WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        assert_eq!(compact_feature(&pool, 1, DEFAULT_DAYS).await.unwrap(), 0);
        assert!(!stamp_compacted(&pool, 1, DEFAULT_DAYS).await.unwrap());
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn a_loaded_message_cannot_be_rewritten_after_unarchive() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;
        let snapshot = compaction::CompactedSnapshot {
            replacement: compaction::compact_content(&original, Some("Bash"), BASH_OUTPUT).unwrap(),
            original: original.clone(),
        };

        // This models the exact gap that existed between loading a batch and
        // issuing each UPDATE.
        sqlx::query("UPDATE features SET status = 'active', archived_at = NULL WHERE id = 1")
            .execute(&pool)
            .await
            .unwrap();

        assert!(
            !store_compacted_if_eligible(&pool, 1, 1, &snapshot, DEFAULT_DAYS, SWEEP_START)
                .await
                .unwrap()
        );
        assert_eq!(content_of(&pool, 1).await, original);
        assert!(content_compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn a_loaded_message_cannot_be_rewritten_after_recent_activity() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;
        let snapshot = compaction::CompactedSnapshot {
            replacement: compaction::compact_content(&original, Some("Bash"), BASH_OUTPUT).unwrap(),
            original: original.clone(),
        };

        sqlx::query(
            "INSERT INTO agent_messages \
             (id, session_id, content, message_type, created_at) \
             VALUES (2, 1, 'scheduled follow-up', 'user_message', datetime('now'))",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert!(
            !store_compacted_if_eligible(&pool, 1, 1, &snapshot, DEFAULT_DAYS, SWEEP_START)
                .await
                .unwrap()
        );
        assert!(!stamp_compacted(&pool, 1, DEFAULT_DAYS).await.unwrap());
        assert_eq!(content_of(&pool, 1).await, original);
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn a_loaded_message_cannot_overwrite_newer_shell_output() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;
        let snapshot = compaction::CompactedSnapshot {
            replacement: compaction::compact_content(&original, Some("Bash"), BASH_OUTPUT).unwrap(),
            original: original.clone(),
        };
        let newer = format!("{original}\nnew output written by the running shell");

        // Managed shell rows are updated in place without changing created_at.
        // This models that write landing after cleanup loaded its snapshot.
        sqlx::query("UPDATE agent_messages SET content = ? WHERE id = 1")
            .bind(&newer)
            .execute(&pool)
            .await
            .unwrap();

        assert!(
            !store_compacted_if_eligible(&pool, 1, 1, &snapshot, DEFAULT_DAYS, SWEEP_START)
                .await
                .unwrap()
        );
        assert_eq!(content_of(&pool, 1).await, newer);
        assert!(compacted_at(&pool, 1).await.is_none());
        assert!(content_compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn a_changed_policy_stops_before_the_next_lossy_rewrite() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let original = huge_output();
        insert_message(&pool, 1, 1, "tool_result", &original).await;

        assert_eq!(
            compact_feature_with_policy(&pool, 1, DEFAULT_DAYS, |_| false)
                .await
                .unwrap(),
            0
        );
        assert_eq!(content_of(&pool, 1).await, original);
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    /// The conversation itself survives at any age — only tool payloads shrink.
    #[tokio::test]
    async fn never_compacts_user_or_assistant_messages() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 400).await;
        let prompt = "please do the thing\n".repeat(2_000);
        let reply = "here is a very long explanation\n".repeat(2_000);
        insert_message(&pool, 1, 1, "user_message", &prompt).await;
        insert_message(&pool, 2, 1, "text", &reply).await;

        assert_eq!(run_without_events(&pool).await, 0);
        assert_eq!(content_of(&pool, 1).await, prompt);
        assert_eq!(content_of(&pool, 2).await, reply);
    }

    #[tokio::test]
    async fn keeps_every_feature_session_and_message_row() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 90).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;

        run_without_events(&pool).await;

        for (table, expected) in [
            ("features", 1),
            ("agent_sessions", 1),
            ("agent_messages", 1),
        ] {
            let count = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(format!(
                "SELECT COUNT(*) FROM {table}"
            )))
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(count, expected, "{table} lost rows");
        }
    }

    #[tokio::test]
    async fn a_second_sweep_does_no_work() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_message(&pool, 1, 1, "tool_result", &huge_output()).await;

        assert_eq!(run_without_events(&pool).await, 1);
        // `compacted_at` is stamped, so the feature isn't even selected again.
        assert_eq!(run_without_events(&pool).await, 0);
    }

    #[tokio::test]
    async fn a_sweep_writes_the_compaction_marker_once_per_feature() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        for id in 1..=3 {
            insert_message(&pool, id, 1, "tool_result", &huge_output()).await;
        }
        sqlx::raw_sql(
            "CREATE TABLE marker_writes (n INTEGER NOT NULL); \
             INSERT INTO marker_writes VALUES (0); \
             CREATE TRIGGER count_marker_writes AFTER UPDATE OF content_compacted_at \
             ON features BEGIN UPDATE marker_writes SET n = n + 1; END;",
        )
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(run_without_events(&pool).await, 3);

        let writes = sqlx::query_scalar::<_, i64>("SELECT n FROM marker_writes")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(writes, 1);
        assert!(content_compacted_at(&pool, 1).await.is_some());
    }

    #[tokio::test]
    async fn walks_past_the_message_batch_size() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        for id in 1..=(MESSAGE_BATCH + 7) {
            insert_message(&pool, id, 1, "tool_result", &huge_output()).await;
        }

        assert_eq!(run_without_events(&pool).await, (MESSAGE_BATCH + 7) as u64);
    }

    /// Each session pages from its own start: a cursor carried over from the
    /// previous session would skip the next one's lower ids.
    #[tokio::test]
    async fn walks_every_row_of_sessions_with_interleaved_ids() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        sqlx::query("INSERT INTO agent_sessions (id, feature_id) VALUES (2, 1)")
            .execute(&pool)
            .await
            .unwrap();
        let rows = 2 * (MESSAGE_BATCH + 3);
        for id in 1..=rows {
            insert_message(&pool, id, 1 + id % 2, "tool_result", &huge_output()).await;
        }

        assert_eq!(run_without_events(&pool).await, rows as u64);
        for id in 1..=rows {
            assert!(
                content_of(&pool, id).await.len() < huge_output().len(),
                "{id}"
            );
        }
    }

    #[tokio::test]
    async fn an_old_archived_screenshot_keeps_its_call_and_a_placeholder() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        let arguments = r#"{"filePath":"/tmp/shot.png","fullPage":true}"#;
        insert_tool_exchange(
            &pool,
            1,
            "mcp__chrome-devtools__take_screenshot",
            arguments,
            &screenshot_output(),
        )
        .await;

        assert_eq!(run_without_events(&pool).await, 1);

        assert_eq!(content_of(&pool, 1).await, arguments);
        let result: serde_json::Value = serde_json::from_str(&content_of(&pool, 2).await).unwrap();
        assert_eq!(
            result,
            serde_json::json!([
                { "type": "text", "text": "Took a screenshot of the current page's viewport." },
                { "type": "text", "text": compaction::IMAGE_PLACEHOLDER },
            ])
        );
        assert!(content_compacted_at(&pool, 1).await.is_some());
    }

    #[tokio::test]
    async fn a_large_output_of_any_tool_is_shortened_with_a_marker() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        let read = (1..=3_000)
            .map(|line| format!("{line:>6}\tline of a large source file"))
            .collect::<Vec<_>>()
            .join("\n");
        insert_tool_exchange(&pool, 1, "Read", r#"{"file_path":"/repo/big.rs"}"#, &read).await;

        assert_eq!(run_without_events(&pool).await, 1);

        let stored = content_of(&pool, 2).await;
        assert!(stored.len() <= compaction::TEXT_LIMIT, "{}", stored.len());
        assert!(stored.starts_with("     1\tline of a large source file"));
        assert!(stored.ends_with("  3000\tline of a large source file"));
        assert!(stored.contains("bytes removed by storage cleanup"));
        assert_eq!(
            content_of(&pool, 1).await,
            r#"{"file_path":"/repo/big.rs"}"#
        );
    }

    #[tokio::test]
    async fn a_conversation_inside_the_window_keeps_its_images_and_outputs() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 3).await;
        insert_tool_exchange(&pool, 1, "view_image", "{}", &screenshot_output()).await;

        assert_eq!(run_without_events(&pool).await, 0);

        assert_eq!(content_of(&pool, 2).await, screenshot_output());
        assert!(content_compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn a_walk_that_rewrites_nothing_leaves_no_compaction_marker() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_tool_exchange(&pool, 1, "Read", "{}", "a short file").await;

        assert_eq!(run_without_events(&pool).await, 0);

        assert!(compacted_at(&pool, 1).await.is_some(), "the walk finished");
        assert!(content_compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn re_walking_a_compacted_conversation_changes_nothing() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        insert_tool_exchange(&pool, 1, "view_image", "{}", &screenshot_output()).await;
        insert_tool_exchange(&pool, 3, "Read", "{}", &"x\n".repeat(20_000)).await;
        insert_message(&pool, 5, 1, "tool_result", &huge_output()).await;
        assert_eq!(run_without_events(&pool).await, 3);
        let compacted = [
            content_of(&pool, 2).await,
            content_of(&pool, 4).await,
            content_of(&pool, 5).await,
        ];

        sqlx::query("UPDATE features SET compacted_at = NULL")
            .execute(&pool)
            .await
            .unwrap();

        assert_eq!(run_without_events(&pool).await, 0);
        for (id, expected) in [2, 4, 5].into_iter().zip(compacted) {
            assert_eq!(content_of(&pool, id).await, expected);
        }
    }

    /// When the call has no `patch_text`, the transcript draws the diff from
    /// the result, so that result's diff must not be shortened.
    #[tokio::test]
    async fn a_file_change_result_that_carries_the_only_diff_keeps_it() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        let patch = "+added line\n".repeat(4_000);
        let result = serde_json::json!({ "patch_text": patch, "status": "completed" }).to_string();
        insert_tool_exchange(
            &pool,
            1,
            "apply_patch",
            r#"{"input":"see result"}"#,
            &result,
        )
        .await;
        let with_own_patch = serde_json::json!({ "patch_text": patch }).to_string();
        insert_tool_exchange(&pool, 3, "ApplyPatch", &with_own_patch, &result).await;

        assert_eq!(run_without_events(&pool).await, 1);

        assert_eq!(content_of(&pool, 2).await, result);
        assert!(content_of(&pool, 4).await.len() < compaction::TEXT_LIMIT);
        assert_eq!(content_of(&pool, 3).await, with_own_patch);
    }

    /// A forked skill keeps its tool's name: only the registry tells its report
    /// from the output of a skill that ran in the conversation.
    #[tokio::test]
    async fn a_registered_call_keeps_its_report() {
        let pool = test_pool().await;
        archived_feature(&pool, 1, 60).await;
        let long = "a finding of the audit\n".repeat(20_000);
        for call_id in [1, 3] {
            insert_tool_exchange(&pool, call_id, "Skill", "{}", &long).await;
        }
        sqlx::query("INSERT INTO agent_subagent_runs VALUES (1, 'call-1')")
            .execute(&pool)
            .await
            .unwrap();

        run_without_events(&pool).await;

        assert_eq!(content_of(&pool, 2).await, long);
        assert!(content_of(&pool, 4).await.len() < long.len());
    }

    /// On the real schema: the API keeps reporting a compacted conversation
    /// after it is restored and continued, which clears the sweep's own stamp.
    #[tokio::test]
    async fn the_compaction_marker_survives_unarchive_and_new_messages() {
        use crate::domain::features::models::FeatureStatus;
        use crate::domain::features::repository::{get_by_id, update_status};

        let pool = crate::shared::test_db::single_connection_pool().await;
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
             INSERT INTO features (id, project_id, title, status, archived_at)
                 VALUES (1, 1, 'old', 'archived', datetime('now', '-60 days'));
             INSERT INTO agent_sessions (id, feature_id, agent_type) VALUES (1, 1, 'session');
             INSERT INTO agent_messages
                 (id, session_id, role, content, message_type, tool_name, tool_use_id, created_at)
                 VALUES (1, 1, 'assistant', '{{}}', 'tool_call', 'view_image', 'c1',
                         datetime('now', '-60 days')),
                        (2, 1, 'tool', '{}', 'tool_result', NULL, 'c1',
                         datetime('now', '-60 days'));",
            screenshot_output().replace('\'', "''")
        )))
        .execute(&pool)
        .await
        .unwrap();

        assert_eq!(run_without_events(&pool).await, 1);
        let marked = get_by_id(&pool, 1)
            .await
            .unwrap()
            .unwrap()
            .content_compacted_at;
        assert!(marked.is_some());

        update_status(&pool, 1, FeatureStatus::Active, &QuietHost)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO agent_messages (session_id, role, content, message_type) \
             VALUES (1, 'user', 'picking this back up', 'user_message')",
        )
        .execute(&pool)
        .await
        .unwrap();
        update_status(&pool, 1, FeatureStatus::Archived, &QuietHost)
            .await
            .unwrap();

        let feature = get_by_id(&pool, 1).await.unwrap().unwrap();
        assert_eq!(feature.content_compacted_at, marked);
        assert!(compacted_at(&pool, 1).await.is_none());
    }

    #[tokio::test]
    async fn candidate_and_patch_lookups_use_indexes_on_the_real_schema() {
        use crate::shared::test_query_plan::{assert_no_full_scan, migrated_pool, plan_details};

        let pool = migrated_pool().await;
        for (sql, binds) in [
            (queries::FEATURE_SESSIONS_SQL, 1),
            (queries::SESSION_CANDIDATES_SQL, 5),
            (queries::CALL_HAS_PATCH_SQL, 2),
        ] {
            let mut query = sqlx::query_as::<_, (i64, i64, i64, String)>(sqlx::AssertSqlSafe(
                format!("EXPLAIN QUERY PLAN {sql}"),
            ));
            for _ in 0..binds {
                query = query.bind(1_i64);
            }
            let plan = plan_details(&query.fetch_all(&pool).await.unwrap());
            assert_no_full_scan(&plan, &[]);
            // A temporary B-tree sorts every remaining row of the walk again
            // for each batch.
            assert!(!plan.contains("USE TEMP B-TREE"), "{plan}");
        }
    }

    #[tokio::test]
    async fn compaction_defaults_off_when_unset() {
        assert_eq!(window_days(), None);
    }
}
