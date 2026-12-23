use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

pub use cadencr_git_status_api::{ConflictKind, FileStageState};

/// Git operation that may remain active while the user resolves conflicts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum GitOperationKind {
    Merge,
    Rebase,
}

/// Strategy for bringing the configured target into the current feature
/// worktree. This is intentionally distinct from finish-branch Merge, which
/// mutates the target worktree instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum UpdateBranchStrategy {
    Rebase,
    Merge,
}

/// Typed result for an operation that can leave recoverable conflicts in the
/// current worktree. The tagged enum prevents completed results from carrying
/// conflict paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum GitOperationResponse {
    Completed,
    Conflicts { conflict_files: Vec<String> },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contract_enums_use_stable_wire_values() {
        assert_eq!(
            serde_json::to_string(&FileStageState::NotApplicable).unwrap(),
            "\"not_applicable\""
        );
        assert_eq!(serde_json::to_string(&ConflictKind::Uu).unwrap(), "\"uu\"");
        assert_eq!(
            serde_json::to_string(&GitOperationKind::Rebase).unwrap(),
            "\"rebase\""
        );
        assert_eq!(
            serde_json::to_string(&UpdateBranchStrategy::Merge).unwrap(),
            "\"merge\""
        );
    }

    #[test]
    fn operation_response_shape_matches_each_outcome() {
        let completed = serde_json::to_value(GitOperationResponse::Completed).unwrap();
        assert_eq!(completed, serde_json::json!({ "outcome": "completed" }));

        let response = GitOperationResponse::Conflicts {
            conflict_files: vec!["src/lib.rs".into()],
        };
        let json = serde_json::to_string(&response).unwrap();
        let decoded: GitOperationResponse = serde_json::from_str(&json).unwrap();

        assert_eq!(decoded, response);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            serde_json::json!({
                "outcome": "conflicts",
                "conflict_files": ["src/lib.rs"]
            })
        );
    }
}
