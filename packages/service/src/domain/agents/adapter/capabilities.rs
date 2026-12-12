//! Runtime controls, independent of the catalog's presentation and the wire protocol.
//! Built-ins provide fixed policies. A workspace probe may instead return a
//! finite mapping, which a running session keeps even as its catalog refreshes.

use std::borrow::Cow;

use super::{
    parse_access_mode_wire, RuntimeAccessMode, RuntimeAccessModeChange, RuntimePermissionMode,
};
use crate::domain::agents::permission_modes::parse_permission_mode;
use crate::domain::agents::runtime::{ProviderCatalogEntry, ProviderPromptCapabilities};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptReceipts {
    #[default]
    Unsupported,
    OnDelivery,
    AtSubmission,
}

impl PromptReceipts {
    pub fn supported(self) -> bool {
        self != Self::Unsupported
    }

    pub fn at_submission(self) -> bool {
        self == Self::AtSubmission
    }

    pub fn steering(enabled: bool) -> Self {
        if enabled {
            Self::AtSubmission
        } else {
            Self::Unsupported
        }
    }
}

pub struct CatalogSnapshot {
    pub entry: ProviderCatalogEntry,
    /// None when the workspace probe failed and there is no usable snapshot.
    pub capabilities: Option<RuntimeCapabilities>,
    pub prompt_capabilities: Option<ProviderPromptCapabilities>,
}

#[derive(Clone, Debug)]
pub enum PermissionModes {
    Fixed(fn(&RuntimePermissionMode) -> bool),
    Mapped(Vec<RuntimePermissionMode>),
}

#[derive(Clone, Debug)]
pub struct AccessModes {
    pub supported: Cow<'static, [RuntimeAccessMode]>,
    pub change: RuntimeAccessModeChange,
}

#[derive(Clone, Debug)]
pub struct RuntimeCapabilities {
    pub permissions: PermissionModes,
    pub default_mode: Cow<'static, str>,
    pub access: Option<AccessModes>,
    pub receipts: PromptReceipts,
}

impl Default for RuntimeCapabilities {
    fn default() -> Self {
        Self {
            permissions: PermissionModes::Fixed(|_| false),
            default_mode: Cow::Borrowed("acceptEdits"),
            access: None,
            receipts: PromptReceipts::Unsupported,
        }
    }
}

impl RuntimeCapabilities {
    pub fn supports_permission_mode(&self, mode: &RuntimePermissionMode) -> bool {
        match &self.permissions {
            PermissionModes::Fixed(supports) => supports(mode),
            PermissionModes::Mapped(modes) => modes.contains(mode),
        }
    }

    pub fn permission_mode(&self, requested: Option<&str>) -> Option<RuntimePermissionMode> {
        let mode = parse_permission_mode(requested.unwrap_or(&self.default_mode));
        self.supports_permission_mode(&mode).then_some(mode)
    }

    pub fn initial_permission_mode(
        &self,
        requested: Option<&str>,
    ) -> Option<RuntimePermissionMode> {
        requested
            .and_then(|wire| self.permission_mode(Some(wire)))
            .or_else(|| self.permission_mode(None))
    }

    pub fn supports_access_mode(&self, mode: &RuntimeAccessMode) -> bool {
        self.access_change(mode).is_some()
    }

    pub fn access_change(&self, mode: &RuntimeAccessMode) -> Option<RuntimeAccessModeChange> {
        self.access
            .as_ref()
            .filter(|access| access.supported.contains(mode))
            .map(|access| access.change)
    }

    pub fn access_mode(
        &self,
        stored: Option<&str>,
        configured: Option<RuntimeAccessMode>,
    ) -> Option<RuntimeAccessMode> {
        stored
            .and_then(parse_access_mode_wire)
            .or(configured)
            .filter(|mode| self.supports_access_mode(mode))
    }
}
