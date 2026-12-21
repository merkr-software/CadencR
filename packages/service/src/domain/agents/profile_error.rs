//! Translate profile reads at the host boundary. A deleted saved profile can
//! be ignored during selection, but an unreadable active one must stop it.

use super::adapter::{RuntimeError, RuntimeProfileError};
use crate::domain::settings_store::file;
use crate::error::AppError;

pub(crate) fn profile_read_error(error: AppError) -> RuntimeError {
    RuntimeError::Profile(match error {
        AppError::NotFound(message) => RuntimeProfileError::NotFound(message),
        AppError::BadRequest(message) => RuntimeProfileError::Invalid(message),
        AppError::Coded {
            code: file::SETTINGS_INVALID,
            message,
            ..
        } => RuntimeProfileError::InvalidSettings(message),
        AppError::Coded {
            code: file::SETTINGS_READ_FAILED,
            message,
            ..
        } => RuntimeProfileError::SettingsReadFailed(message),
        AppError::Internal(detail) => RuntimeProfileError::Internal(detail.to_string()),
        other => RuntimeProfileError::Internal(other.to_string()),
    })
}

impl AppError {
    /// An explicitly selected missing profile is a bad selection. The
    /// profile-management endpoints still report missing resources as 404.
    pub(crate) fn from_profile(error: RuntimeError) -> Self {
        let RuntimeError::Profile(profile) = error else {
            return Self::BadRequest(error.to_string());
        };
        match profile {
            RuntimeProfileError::NotFound(message) | RuntimeProfileError::Invalid(message) => {
                Self::BadRequest(message)
            }
            RuntimeProfileError::InvalidSettings(message) => file::invalid_settings(message),
            RuntimeProfileError::SettingsReadFailed(message) => {
                file::read_failed_from_message(message)
            }
            RuntimeProfileError::Internal(message) => Self::internal(message),
        }
    }
}
