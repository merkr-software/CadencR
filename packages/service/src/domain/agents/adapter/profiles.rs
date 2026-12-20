use super::catalog::ProviderProfilesResponse;
use super::{ResolvedRuntimeProfile, RuntimeError};

/// Local profile reads supplied by the host. Selection and catalog discovery
/// work without a running CLI. Providers can refine the revision at launch.
pub trait LocalProfileSource: Send + Sync {
    fn active_id(&self) -> Result<Option<String>, RuntimeError>;
    fn catalog(&self) -> Result<ProviderProfilesResponse, RuntimeError>;
    fn resolve(&self, selection: Option<&str>) -> Result<ResolvedRuntimeProfile, RuntimeError>;
}
