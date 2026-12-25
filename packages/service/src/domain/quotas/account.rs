//! Whose limits: a provider and the profile its CLI signs in with.

use crate::domain::agents::providers::{
    canonical_provider_or_error, runtime_adapter, ProviderAdapterHandle,
};
use crate::error::AppError;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct QuotaAccount {
    pub provider: String,
    /// `None` for a provider without profiles.
    pub profile: Option<String>,
}

impl QuotaAccount {
    /// The account behind `profile`, or behind the provider's selected
    /// profile when omitted: both ways to name it share one entry.
    pub fn resolve(
        provider: &str,
        profile: Option<&str>,
    ) -> Result<(Self, ProviderAdapterHandle), AppError> {
        let provider = canonical_provider_or_error(provider)
            .map_err(|error| AppError::BadRequest(error.to_string()))?;
        let adapter = runtime_adapter(&provider).ok_or_else(|| {
            AppError::BadRequest(format!("provider '{provider}' is not available"))
        })?;
        let profile = match (adapter.default_profile_id(), profile) {
            (None, _) => None,
            (Some(_), Some(profile)) => Some(profile.to_owned()),
            (Some(default), None) => Some(
                adapter
                    .active_profile_id()
                    .map_err(crate::domain::agents::profile_selection_error)?
                    .unwrap_or_else(|| default.to_owned()),
            ),
        };
        Ok((Self { provider, profile }, adapter))
    }
}
