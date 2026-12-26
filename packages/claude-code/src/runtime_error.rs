use claude_agent_sdk_rs::SdkError;

use cadencr_agent_api::adapter::RuntimeError;

pub(super) fn map_sdk_error(value: SdkError) -> RuntimeError {
    match value {
        SdkError::CliNotFound { searched } => RuntimeError::cli_not_found("claude", searched),
        SdkError::ControlRequestFailed { subtype, message } => {
            RuntimeError::ControlRequestRejected { subtype, message }
        }
        ended @ (SdkError::ProcessSignaled { .. } | SdkError::ProcessExit { .. }) => {
            RuntimeError::process_ended(ended.to_string())
        }
        // The CLI's stdin is gone: it never got the request.
        SdkError::InputClosed => RuntimeError::connection_lost(value.to_string()),
        SdkError::IoError(ref error) if error.kind() == std::io::ErrorKind::BrokenPipe => {
            RuntimeError::connection_lost(value.to_string())
        }
        other => RuntimeError::Generic(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dead_cli_is_a_process_end() {
        let killed = SdkError::ProcessSignaled {
            signal: 9,
            stderr: String::new(),
        };
        let error = map_sdk_error(killed);
        assert!(error.is_process_end(), "{error:?}");
        assert!(error.to_string().contains("SIGKILL"), "{error}");
        let exited = SdkError::ProcessExit {
            code: Some(1),
            stderr: "boom".into(),
        };
        assert!(map_sdk_error(exited).is_process_end());
    }

    #[test]
    fn a_prompt_written_to_a_dead_cli_is_a_lost_connection() {
        let pipe = std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        assert!(map_sdk_error(SdkError::InputClosed).is_connection_lost());
        assert!(map_sdk_error(SdkError::IoError(pipe)).is_connection_lost());
        let other = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(!map_sdk_error(SdkError::IoError(other)).is_connection_lost());
    }
}
