use serde_json::{json, Value};

use super::{source_request, McpContext};
use crate::domain::mcp::control::SET_GOAL_ENDPOINT;
use crate::domain::mcp::tools::helpers::required_str;

/// Relay `project_set_goal` to the service, which knows the agent's provider
/// and owns its queue.
pub(crate) async fn set_goal(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let request = goal_request(args, ctx)?;
    ctx.control()?
        .post_json_quick(SET_GOAL_ENDPOINT, request)
        .await
        .map_err(String::from)
}

fn goal_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = source_request(ctx, "project_set_goal")?;
    request["objective"] = json!(required_str(args, "objective")?);
    Ok(request)
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;

    #[tokio::test]
    async fn a_goal_carries_its_conversation_and_needs_an_objective() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        let ctx = McpContext::builder()
            .read_pool(pool)
            .feature_id(42)
            .source_session_id(777)
            .build();
        assert_eq!(
            goal_request(&json!({ "objective": "all tests pass" }), &ctx).unwrap(),
            json!({
                "source_feature_id": 42, "source_session_id": 777, "objective": "all tests pass"
            })
        );
        let error = goal_request(&json!({ "goal": "x" }), &ctx).unwrap_err();
        assert!(error.contains("objective"), "{error}");
    }
}
