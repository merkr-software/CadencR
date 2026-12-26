use std::collections::HashMap;

use serde_json::{json, Map, Value};
use sqlx::{FromRow, QueryBuilder, Sqlite};

use crate::domain::mcp::context::McpContext;
use crate::domain::mcp::tools::helpers::{
    not_in_project, require_i64, require_session_ids, RECORDED_BRANCH_SQL,
};
use crate::domain::mcp::tools::project_control;
use crate::domain::mcp::tools::workspace_args::push_i64_filter;

#[derive(FromRow)]
struct WorktreeRow {
    session_id: i64,
    status: String,
    runtime_provider: Option<String>,
    model: Option<String>,
    feature_id: i64,
    feature_title: String,
    worktree_mode: Option<String>,
    worktree_path: Option<String>,
    branch: Option<String>,
    worktree_base_branch: Option<String>,
}

/// Without a session id: where every session of the project works, from the
/// database alone. With `session_id` or `session_ids`: those sessions, their
/// checked-out branch and the files each one changed, which the service reads.
pub async fn get_worktree_status(ctx: &McpContext, args: &Value) -> Result<Value, String> {
    let project_id = current_project_id(ctx).await?;
    let sessions = match requested_sessions(args)? {
        None => query_worktrees(ctx, project_id, &[])
            .await?
            .into_iter()
            .map(worktree_json)
            .collect(),
        Some(ids) => {
            let rows = query_worktrees(ctx, project_id, &ids).await?;
            // The one session asked for by `session_id`: the call has nothing
            // else to answer.
            if args.get("session_ids").is_none() && rows.is_empty() {
                return Err(not_in_project(ids[0], project_id));
            }
            changed_sessions(ctx, project_id, &ids, rows).await?
        }
    };
    Ok(json!({
        "project_id": project_id,
        "source_session_id": ctx.source_session_id,
        "sessions": sessions
    }))
}

fn requested_sessions(args: &Value) -> Result<Option<Vec<i64>>, String> {
    match (args.get("session_ids"), args.get("session_id")) {
        (Some(_), Some(_)) => Err("Give session_id or session_ids, not both".into()),
        (Some(_), None) => require_session_ids(args).map(Some),
        (None, Some(_)) => Ok(Some(vec![require_i64(args, "session_id")?])),
        (None, None) => Ok(None),
    }
}

/// `ids` in order, each with what it changed, or why it has no answer.
async fn changed_sessions(
    ctx: &McpContext,
    project_id: i64,
    ids: &[i64],
    rows: Vec<WorktreeRow>,
) -> Result<Vec<Value>, String> {
    let known: Vec<i64> = rows.iter().map(|row| row.session_id).collect();
    let changes = project_control::worktree_changes(&known, ctx).await?;
    let mut answers: HashMap<i64, Value> = rows
        .into_iter()
        .map(|row| (row.session_id, worktree_json(row)))
        .collect();
    for change in changes {
        let answer = change
            .get("session_id")
            .and_then(Value::as_i64)
            .and_then(|id| answers.get_mut(&id));
        if let (Some(answer), Value::Object(change)) = (answer, change) {
            add_changes(answer, change);
        }
    }
    Ok(ids
        .iter()
        .map(|id| {
            answers.remove(id).unwrap_or_else(
                || json!({ "session": { "id": id }, "error": not_in_project(*id, project_id) }),
            )
        })
        .collect())
}

/// What describes the checkout goes with the worktree, the rest beside it.
fn add_changes(answer: &mut Value, mut changes: Map<String, Value>) {
    changes.remove("session_id");
    // A checkout Git could not read keeps the recorded branch.
    if let Some(branch) = changes.remove("branch").filter(|branch| !branch.is_null()) {
        answer["worktree"]["branch"] = branch;
    }
    for field in ["checkout", "target_branch"] {
        answer["worktree"][field] = changes.remove(field).unwrap_or(Value::Null);
    }
    for (field, value) in changes {
        answer[field] = value;
    }
}

async fn current_project_id(ctx: &McpContext) -> Result<i64, String> {
    sqlx::query_scalar("SELECT project_id FROM features WHERE id = ?")
        .bind(ctx.feature_id)
        .fetch_optional(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to resolve current project: {e}"))?
        .ok_or_else(|| format!("Feature {} does not belong to a project", ctx.feature_id))
}

async fn query_worktrees(
    ctx: &McpContext,
    project_id: i64,
    session_ids: &[i64],
) -> Result<Vec<WorktreeRow>, String> {
    let mut builder = QueryBuilder::<Sqlite>::new(
        "SELECT s.id AS session_id, s.status, s.runtime_provider, s.model,
                f.id AS feature_id, f.title AS feature_title,
                wm.value AS worktree_mode, wp.value AS worktree_path,
                wbase.value AS worktree_base_branch, ",
    );
    builder.push(RECORDED_BRANCH_SQL).push(
        " AS branch
         FROM agent_sessions s
         JOIN features f ON f.id = s.feature_id
         LEFT JOIN feature_settings wm ON wm.feature_id = f.id AND wm.key = 'worktree_mode'
         LEFT JOIN feature_settings wp ON wp.feature_id = f.id AND wp.key = 'worktree_path'
         LEFT JOIN feature_settings wbase ON wbase.feature_id = f.id AND wbase.key = 'worktree_base_branch'
         WHERE f.project_id = ",
    );
    builder.push_bind(project_id);
    push_i64_filter(&mut builder, "s.id", session_ids);
    builder.push(" ORDER BY s.id ASC");
    builder
        .build_query_as()
        .fetch_all(&ctx.read_pool)
        .await
        .map_err(|e| format!("Failed to read project worktree status: {e}"))
}

fn worktree_json(row: WorktreeRow) -> Value {
    json!({
        "session": {
            "id": row.session_id,
            "status": row.status,
            "provider": row.runtime_provider,
            "model": row.model
        },
        "feature": { "id": row.feature_id, "title": row.feature_title },
        "worktree": {
            "mode": row.worktree_mode,
            "path": row.worktree_path,
            "branch": row.branch,
            "base_branch": row.worktree_base_branch
        }
    })
}
