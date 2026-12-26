//! `project_report_review_findings`: checked here so a malformed call fails at
//! once with the finding to fix, then relayed to the service, which keeps it.

use serde_json::{json, Value};

use super::{source_request, McpContext};
use crate::domain::forge_conversations::{
    check_findings, check_head, NewFinding, MAX_REPORT_CHARS,
};
use crate::domain::mcp::control::REVIEW_FINDINGS_ENDPOINT;
use crate::domain::mcp::tools::helpers::require_i64;

/// Not retried: a retried report after a lost answer would add every finding
/// a second time.
pub(crate) async fn report_review_findings(
    args: &Value,
    ctx: &McpContext,
) -> Result<Value, String> {
    let request = report_request(args, ctx)?;
    ctx.control()?
        .post_json_quick(REVIEW_FINDINGS_ENDPOINT, request)
        .await
        .map_err(String::from)
}

fn report_request(args: &Value, ctx: &McpContext) -> Result<Value, String> {
    let mut request = source_request(ctx, "project_report_review_findings")?;
    request["pull_request"] = json!(require_i64(args, "pull_request")?);
    let head = args.get("head_sha").and_then(Value::as_str).unwrap_or("");
    request["head_sha"] = json!(check_head(head)?);
    request["summary"] = match args.get("summary") {
        None | Some(Value::Null) => Value::Null,
        Some(Value::String(text)) if text.chars().count() <= MAX_REPORT_CHARS => {
            json!(text.trim())
        }
        Some(Value::String(_)) => {
            return Err(format!(
                "`summary` takes at most {MAX_REPORT_CHARS} characters"
            ))
        }
        Some(_) => return Err("`summary` must be a string".into()),
    };
    let findings = args
        .get("findings")
        .and_then(Value::as_array)
        .ok_or("`findings` must be an array, empty when there is nothing to say")?;
    let findings = findings
        .iter()
        .enumerate()
        .map(|(index, finding)| {
            serde_json::from_value::<NewFinding>(finding.clone())
                .map_err(|error| format!("finding {}: {error}", index + 1))
        })
        .collect::<Result<Vec<_>, _>>()?;
    check_findings(&findings)?;
    request["findings"] = json!(findings);
    Ok(request)
}

#[cfg(test)]
mod tests {
    use sqlx::sqlite::SqlitePoolOptions;

    use super::*;

    async fn ctx() -> McpContext {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        McpContext::builder()
            .read_pool(pool)
            .feature_id(42)
            .source_session_id(777)
            .build()
    }

    #[tokio::test]
    async fn a_report_carries_its_source_and_its_findings() {
        let request = report_request(
            &json!({
                "pull_request": 142, "head_sha": "A".repeat(40), "summary": " Fine overall ",
                "findings": [{"path": "a.rs", "line": 3, "severity": "suggestion", "title": "Name it"}]
            }),
            &ctx().await,
        )
        .unwrap();
        assert_eq!(request["source_session_id"], 777);
        assert_eq!(request["summary"], "Fine overall");
        assert_eq!(request["head_sha"], "a".repeat(40));
        assert_eq!(request["findings"][0]["severity"], "suggestion");
    }

    #[tokio::test]
    async fn a_malformed_report_says_which_finding_to_fix() {
        let ctx = ctx().await;
        let finding = json!({"path": "a.rs", "line": 3, "severity": "must_fix", "title": "t"});
        for (mut args, needle) in [
            (json!({"findings": []}), "pull_request"),
            (json!({"pull_request": 1}), "must be an array"),
            (
                json!({"pull_request": 1, "head_sha": "abc1234", "findings": []}),
                "`head_sha` must be the full SHA",
            ),
            (
                json!({"pull_request": 1, "findings": [finding, {"path": "a.rs", "line": 3, "severity": "critical", "title": "t"}]}),
                "finding 2: unknown variant `critical`",
            ),
            (
                json!({"pull_request": 1, "findings": [{"path": "a.rs", "line": 0, "severity": "must_fix", "title": "t"}]}),
                "finding 1: `line` starts at 1",
            ),
            (
                json!({"pull_request": 1, "findings": [], "summary": "x".repeat(MAX_REPORT_CHARS + 1)}),
                "`summary` takes at most",
            ),
        ] {
            if args.get("head_sha").is_none() {
                args["head_sha"] = json!("a".repeat(40));
            }
            let error = report_request(&args, &ctx).unwrap_err();
            assert!(error.contains(needle), "{args}: {error}");
        }
    }
}
