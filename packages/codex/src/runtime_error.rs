use codex_app_server_sdk_rs::SdkError;

use cadencr_agent_api::adapter::RuntimeError;

pub(super) fn map_sdk_error(error: SdkError) -> RuntimeError {
    if let SdkError::CliNotFound { searched } = error {
        return RuntimeError::cli_not_found("codex", searched);
    }
    if connection_lost(&error) {
        return RuntimeError::connection_lost(error.to_string());
    }
    // The app-server turned the request down without running it: a
    // protocol mismatch, never the provider being overloaded.
    if error.rpc_kind().is_some_and(|kind| kind.is_rejection()) {
        RuntimeError::request_rejected(format!("Codex {error}"))
    } else {
        RuntimeError::new(error.to_string())
    }
}

/// The app-server, or its pipes, went away with the request unanswered.
fn connection_lost(error: &SdkError) -> bool {
    match error {
        SdkError::StdoutClosed | SdkError::ProcessExited | SdkError::ResponseClosed => true,
        SdkError::Io(error) => error.kind() == std::io::ErrorKind::BrokenPipe,
        _ => false,
    }
}

/// The app-server process ended on its own while its stream was open (the
/// event loop reports none for a close Cadencr asked for): a process end, which
/// the stream reader resumes like any agent that died mid-turn.
pub fn app_server_exited(status: Option<i32>, signal: Option<i32>) -> RuntimeError {
    let how = match (status, signal) {
        (_, Some(signal)) => format!(" (signal {signal})"),
        (Some(status), None) => format!(" (status {status})"),
        (None, None) => String::new(),
    };
    RuntimeError::process_ended(format!("Codex app-server exited{how}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_server_that_exited_is_a_process_end() {
        let killed = app_server_exited(None, Some(9));
        assert!(killed.is_process_end(), "{killed:?}");
        assert_eq!(killed.to_string(), "Codex app-server exited (signal 9)");
        assert!(app_server_exited(Some(1), None).is_process_end());
        assert!(app_server_exited(None, None).is_process_end());
    }

    #[test]
    fn a_request_the_app_server_died_on_is_a_lost_connection() {
        let pipe = std::io::Error::from(std::io::ErrorKind::BrokenPipe);
        for error in [
            SdkError::StdoutClosed,
            SdkError::ProcessExited,
            SdkError::ResponseClosed,
            SdkError::Io(pipe),
        ] {
            let text = error.to_string();
            let mapped = map_sdk_error(error);
            assert!(mapped.is_connection_lost(), "{mapped:?}");
            assert_eq!(mapped.to_string(), text);
        }
        assert!(!rpc(-32001, "Server overloaded").is_connection_lost());
        assert!(!map_sdk_error(SdkError::Timeout("request")).is_connection_lost());
    }

    fn rpc(code: i64, message: &str) -> RuntimeError {
        map_sdk_error(SdkError::Rpc {
            code,
            message: message.to_string(),
        })
    }

    #[test]
    fn a_request_codex_refused_is_a_rejection_not_a_generic_failure() {
        let rejected = rpc(
            -32600,
            "Invalid request: unknown variant `thread/rollback`, expected one of `initialize`, `account/rateLimits/read`",
        );
        assert!(
            matches!(
                &rejected,
                RuntimeError::RequestRejected(message)
                    if message == "Codex app-server returned error -32600: Invalid request: unknown variant `thread/rollback`"
            ),
            "{rejected:?}"
        );
        for code in [-32700, -32601, -32602] {
            assert!(matches!(rpc(code, "x"), RuntimeError::RequestRejected(_)));
        }
        for code in [-32603, -32001, -32000] {
            assert!(matches!(rpc(code, "x"), RuntimeError::Generic(_)), "{code}");
        }
    }
}
