use sqlx::AssertSqlSafe;

use crate::sessions::reading_order::{Cut, BEFORE_CUT, IN_READING_ORDER, MOVED};

/// Share the source worktree. Provisioning then short-circuits on the existing
/// path instead of attempting a second `git worktree add`.
///
/// `feature_branch` travels with it for the same reason `worktree_branch` does:
/// a fork works on the source's branch rather than getting its own, so without
/// it a forked worktree-free feature falls back to whatever the shared project
/// checkout has on HEAD.
///
/// How the worktree was made stays with the source, which the fork did not do:
/// it starts `ready`, or its first prompt would run the source's setup again.
pub async fn copy_worktree_settings(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    new_feature_id: i64,
    source_feature_id: i64,
) -> Result<(), sqlx::Error> {
    let [forked_from, setup_run, setup_error, setup_log] =
        cadencr_projects::workflow::worktree::WORKTREE_ORIGIN_SETTINGS;
    sqlx::query(
        "INSERT INTO feature_settings (feature_id, key, value) \
         SELECT ?, key, CASE key WHEN 'worktree_setup_step' THEN 'ready' ELSE value END \
         FROM feature_settings \
         WHERE feature_id = ? \
         AND (key LIKE 'worktree%' OR key = 'skip_worktree' OR key = ?) \
         AND key NOT IN (?, ?, ?, ?)",
    )
    .bind(new_feature_id)
    .bind(source_feature_id)
    .bind(cadencr_git::service::SETTING_FEATURE_BRANCH)
    .bind(forked_from)
    .bind(setup_run)
    .bind(setup_error)
    .bind(setup_log)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Mark the forked conversation's first message as session-generated from the
/// source feature, so the existing provenance badge renders "forked from …".
/// No-op when the fork keeps nothing (forking at the first message).
pub async fn record_fork_lineage(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    new_session_id: i64,
    source_session_id: i64,
    source_feature_id: i64,
    source_message_id: i64,
) -> Result<(), sqlx::Error> {
    let first_message_id: Option<i64> =
        sqlx::query_scalar("SELECT MIN(id) FROM agent_messages WHERE session_id = ?")
            .bind(new_session_id)
            .fetch_one(&mut **tx)
            .await?;
    let Some(first_message_id) = first_message_id else {
        return Ok(());
    };

    sqlx::query(
        "INSERT INTO agent_message_origins \
            (message_id, origin_kind, source_session_id, source_feature_id, source_message_id, note) \
         VALUES (?, 'session_generated', ?, ?, ?, ?) \
         ON CONFLICT(message_id) DO NOTHING",
    )
    .bind(first_message_id)
    .bind(source_session_id)
    .bind(source_feature_id)
    .bind(source_message_id)
    .bind(crate::sessions::models::FORKED_CONVERSATION_NOTE)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Carry the origin of every copied message to its copy, so a widget answer,
/// a message another session's agent sent or a restart continuation reads as
/// it did in the source instead of as the person's own prompt.
///
/// The prefix was copied in reading order into a session that held nothing, so
/// the n-th source message before the cut is the n-th message of the fork.
/// Runs after [`record_fork_lineage`]: its marker keeps the first message.
pub async fn copy_message_origins(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    new_session_id: i64,
    source_session_id: i64,
    cut: &Cut,
) -> Result<(), sqlx::Error> {
    // `WHERE true` keeps SQLite from reading `ON CONFLICT` as a join clause.
    sqlx::query(AssertSqlSafe(format!(
        "INSERT INTO agent_message_origins \
            (message_id, origin_kind, source_session_id, source_feature_id, source_project_id, \
             source_message_id, note, created_at) \
         SELECT copied.id, o.origin_kind, o.source_session_id, o.source_feature_id, \
             o.source_project_id, o.source_message_id, o.note, o.created_at \
         FROM (SELECT m.id, ROW_NUMBER() OVER (ORDER BY {IN_READING_ORDER}) AS position \
               FROM agent_messages AS m LEFT JOIN {MOVED} AS moved ON moved.id = m.id \
               WHERE m.session_id = ? AND {BEFORE_CUT}) AS source \
         JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS position \
               FROM agent_messages WHERE session_id = ?) AS copied \
           ON copied.position = source.position \
         JOIN agent_message_origins o ON o.message_id = source.id \
         WHERE true \
         ON CONFLICT(message_id) DO NOTHING"
    )))
    .bind(&cut.moved)
    .bind(source_session_id)
    .bind(cut.through)
    .bind(&cut.later)
    .bind(new_session_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Carry the sub-agent registry facts of every carrier the fork kept, so its
/// sub-agent cards keep their status and configuration. Nothing runs in the
/// fork yet: a run still live in the source lands stopped.
pub async fn copy_subagent_runs(
    tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    new_session_id: i64,
    source_session_id: i64,
) -> Result<(), sqlx::Error> {
    let now = cadencr_agents::subagents::model::now_timestamp();
    sqlx::query(
        "INSERT INTO agent_subagent_runs \
            (session_id, tool_use_id, parent_tool_use_id, status, status_reason, agent_type, \
             agent_name, description, prompt, model, model_resolved, reasoning_effort, background, \
             child_session_id, duration_ms, total_tokens, tool_use_count, result_summary, \
             started_at, ended_at, updated_at) \
         SELECT ?, r.tool_use_id, r.parent_tool_use_id, \
             CASE WHEN r.status = 'running' THEN 'stopped' ELSE r.status END, \
             CASE WHEN r.status = 'running' THEN ? ELSE r.status_reason END, \
             r.agent_type, r.agent_name, r.description, r.prompt, r.model, r.model_resolved, \
             r.reasoning_effort, r.background, r.child_session_id, r.duration_ms, \
             r.total_tokens, r.tool_use_count, r.result_summary, r.started_at, \
             CASE WHEN r.status = 'running' THEN COALESCE(r.ended_at, ?) ELSE r.ended_at END, ? \
         FROM agent_subagent_runs r \
         WHERE r.session_id = ? AND EXISTS ( \
             SELECT 1 FROM agent_messages m \
             WHERE m.session_id = ? AND m.tool_use_id = r.tool_use_id) \
         ORDER BY r.id",
    )
    .bind(new_session_id)
    .bind(cadencr_agents::adapter::stop_reason::RUNTIME_ENDED)
    .bind(&now)
    .bind(&now)
    .bind(source_session_id)
    .bind(new_session_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
