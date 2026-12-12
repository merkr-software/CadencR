use sqlx::migrate::Migrator;
use sqlx::sqlite::SqlitePoolOptions;

const VERSION: i64 = 20261212120000;

/// `(feature_id, step, position, status, force, implied, reason, message, detail, updated_at)`.
type StepRow = (
    i64,
    String,
    i64,
    String,
    bool,
    bool,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
);

/// Journals written before the destroy step keep every row and field; the
/// steps after it move one position on, and the table now takes the step. A
/// row whose conversation is gone does not abort the migration.
#[tokio::test]
async fn existing_journals_survive_and_the_destroy_step_is_accepted() {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    let migrator = sqlx::migrate!("./migrations");
    let before = Migrator {
        migrations: migrator
            .iter()
            .filter(|m| m.version < VERSION)
            .cloned()
            .collect::<Vec<_>>()
            .into(),
        ..Migrator::DEFAULT
    };
    before.run(&pool).await.unwrap();
    sqlx::raw_sql(
        "PRAGMA foreign_keys = ON;
         INSERT INTO projects (id, name, path) VALUES (1, 'p', '/p');
         INSERT INTO features (id, project_id, title, status) VALUES
             (1, 1, 'blocked cleanup', 'archived'),
             (2, 1, 'settled cleanup', 'archived');
         INSERT INTO feature_archive_cleanup_steps
             (feature_id, step, position, status, force, implied, reason, message, detail, updated_at)
         VALUES
             (1, 'terminals', 0, 'done', 0, 0, NULL, NULL, 'killed 1 shell(s)', '2026-12-01 10:00:00'),
             (1, 'browser_tabs', 1, 'pending', 0, 0, 'waiting for the desktop app', NULL, NULL, '2026-12-01 10:00:01'),
             (1, 'worktree', 2, 'blocked', 1, 0, 'dirty_worktree', 'Worktree has uncommitted or untracked changes', NULL, '2026-12-01 10:00:02'),
             (1, 'branch', 3, 'pending', 0, 0, 'waiting for the worktree removal', NULL, NULL, '2026-12-01 10:00:03'),
             (2, 'worktree', 2, 'skipped', 0, 1, 'No worktree found for this feature', NULL, NULL, '2026-12-01 11:00:00'),
             (2, 'branch', 3, 'done', 0, 0, NULL, NULL, NULL, '2026-12-01 11:00:01');
         PRAGMA foreign_keys = OFF;
         INSERT INTO feature_archive_cleanup_steps (feature_id, step, position, status)
             VALUES (99, 'worktree', 2, 'pending');
         PRAGMA foreign_keys = ON;",
    )
    .execute(&pool)
    .await
    .unwrap();

    migrator.run(&pool).await.unwrap();

    let rows: Vec<StepRow> = sqlx::query_as(
        "SELECT feature_id, step, position, status, force, implied, reason, message, detail, updated_at \
         FROM feature_archive_cleanup_steps ORDER BY feature_id, position",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let row = |feature_id, step: &str, position, status: &str, force, implied| {
        (
            feature_id,
            step.to_string(),
            position,
            status.to_string(),
            force,
            implied,
        )
    };
    let shape: Vec<_> = rows
        .iter()
        .map(|r| (r.0, r.1.clone(), r.2, r.3.clone(), r.4, r.5))
        .collect();
    assert_eq!(
        shape,
        vec![
            row(1, "terminals", 0, "done", false, false),
            row(1, "browser_tabs", 1, "pending", false, false),
            row(1, "worktree", 3, "blocked", true, false),
            row(1, "branch", 4, "pending", false, false),
            row(2, "worktree", 3, "skipped", false, true),
            row(2, "branch", 4, "done", false, false),
        ]
    );
    let blocked = &rows[2];
    assert_eq!(blocked.6.as_deref(), Some("dirty_worktree"));
    assert_eq!(
        blocked.7.as_deref(),
        Some("Worktree has uncommitted or untracked changes")
    );
    assert_eq!(rows[0].8.as_deref(), Some("killed 1 shell(s)"));
    assert_eq!(blocked.9, "2026-12-01 10:00:02");

    sqlx::query(
        "INSERT INTO feature_archive_cleanup_steps (feature_id, step, position, status) \
         VALUES (1, 'destroy_commands', 2, 'pending')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let rejected = sqlx::query(
        "INSERT INTO feature_archive_cleanup_steps (feature_id, step, position, status) \
         VALUES (2, 'nonsense', 9, 'pending')",
    )
    .execute(&pool)
    .await;
    assert!(rejected.is_err(), "the step check still holds");

    // The cascade from features still holds, and so does the status index.
    sqlx::query("DELETE FROM features WHERE id = 2")
        .execute(&pool)
        .await
        .unwrap();
    let left: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM feature_archive_cleanup_steps WHERE feature_id = 2",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(left, 0);
    let index: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM sqlite_master \
         WHERE type = 'index' AND name = 'idx_feature_archive_cleanup_steps_status'",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(index, 1);
    let violations: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM pragma_foreign_key_check")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(violations, 0);
}
