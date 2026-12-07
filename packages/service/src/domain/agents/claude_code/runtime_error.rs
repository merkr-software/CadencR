use crate::domain::agents::adapter::RuntimeError;

impl From<claude_agent_sdk_rs::SdkError> for RuntimeError {
    fn from(value: claude_agent_sdk_rs::SdkError) -> Self {
        match value {
            claude_agent_sdk_rs::SdkError::CliNotFound { searched } => {
                Self::cli_not_found("claude", searched)
            }
            claude_agent_sdk_rs::SdkError::ControlRequestFailed { subtype, message } => {
                Self::ControlRequestRejected { subtype, message }
            }
            ended @ (claude_agent_sdk_rs::SdkError::ProcessSignaled { .. }
            | claude_agent_sdk_rs::SdkError::ProcessExit { .. }) => {
                Self::process_ended(ended.to_string())
            }
            other => Self::Generic(other.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_cli_is_a_process_end() {
        let killed = claude_agent_sdk_rs::SdkError::ProcessSignaled {
            signal: 9,
            stderr: String::new(),
        };
        let error = RuntimeError::from(killed);
        assert!(error.is_process_end(), "{error:?}");
        assert!(error.to_string().contains("SIGKILL"), "{error}");
        let exited = claude_agent_sdk_rs::SdkError::ProcessExit {
            code: Some(1),
            stderr: "boom".into(),
        };
        assert!(RuntimeError::from(exited).is_process_end());
    }
}
