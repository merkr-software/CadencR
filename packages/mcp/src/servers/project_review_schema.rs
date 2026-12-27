//! `project_report_review_findings`: how an agent hands its review of a pull
//! request to the user instead of posting it.

use serde_json::{json, Value};

use cadencr_conversations::forge_conversations::MAX_FINDINGS;

pub(super) const REVIEW_TOOL: &str = "project_report_review_findings";

pub(super) fn description() -> &'static str {
    "Hand your review of a pull request to the user, who reads each finding beside the diff in CadencR and decides what to publish. Use it whenever you review a pull request; never post comments or reviews to the forge unless asked. Report only what you verified in the code, once each, at the exact lines of the diff. Calls add up."
}

pub(super) fn schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "pull_request": { "type": "integer", "description": "Its number." },
            "head_sha": { "type": "string", "description": "Full SHA of the head you read." },
            "summary": { "type": "string", "description": "Your verdict in a few sentences of Markdown; replaces the previous one." },
            "findings": {
                "type": "array",
                "description": format!("At most {MAX_FINDINGS}; empty when there is nothing to fix."),
                "items": {
                    "type": "object",
                    "properties": {
                        "path": { "type": "string", "description": "Relative to the repository's root." },
                        "line": { "type": "integer", "description": "Last line it is about, in the new file (old file with side=old)." },
                        "start_line": { "type": "integer", "description": "First line, when several." },
                        "side": { "type": "string", "enum": ["old", "new"] },
                        "severity": { "type": "string", "enum": ["must_fix", "should_fix", "suggestion"] },
                        "title": { "type": "string", "description": "The problem in one sentence." },
                        "body": { "type": "string", "description": "Markdown, written to the author: what happens, when, and the fix." }
                    },
                    "required": ["path", "line", "severity", "title"]
                }
            }
        },
        "required": ["pull_request", "head_sha", "findings"]
    })
}
