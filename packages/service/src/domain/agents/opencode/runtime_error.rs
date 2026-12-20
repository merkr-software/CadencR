use opencode_sdk_rs::SdkError;

use crate::domain::agents::adapter::RuntimeError;

pub(in crate::domain::agents) fn map_sdk_error(value: SdkError) -> RuntimeError {
    match value {
        SdkError::CliNotFound { searched } => RuntimeError::cli_not_found("opencode", searched),
        other => RuntimeError::Generic(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_not_found_maps_to_structured_runtime_error() {
        let searched = vec![std::path::PathBuf::from("/custom/opencode")];
        let error = map_sdk_error(SdkError::CliNotFound {
            searched: searched.clone(),
        });
        assert!(matches!(
            error,
            RuntimeError::CliNotFound {
                ref provider,
                searched: ref actual,
            } if provider == "opencode" && *actual == searched
        ));
    }
}
