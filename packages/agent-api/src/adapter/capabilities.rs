//! Runtime controls, independent of the catalog's presentation and the wire protocol.
//! Built-ins provide fixed policies. A workspace probe may instead return a
//! finite mapping, which a running session keeps even as its catalog refreshes.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use super::catalog::{ProviderCatalogEntry, ProviderPromptCapabilities};
use super::{
    parse_access_mode_wire, RuntimeAccessMode, RuntimeAccessModeChange, RuntimePermissionMode,
};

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

/// What keeps a session asked to stay read-only from writing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ReadOnlyGuarantee {
    /// The operating system refuses the writes of its own edits and shell commands.
    Sandbox,
    /// The provider's own read-only mode refuses file edits. A shell command
    /// that writes is only held back by the provider's permission rules.
    Mode,
    /// The provider has no read-only mode: only its instructions say so.
    Instructions,
}

#[derive(Clone, Debug)]
pub struct RuntimeCapabilities {
    pub permissions: PermissionModes,
    pub default_mode: Cow<'static, str>,
    pub access: Option<AccessModes>,
    pub receipts: PromptReceipts,
    /// `Ask` runs in a sandbox where edits and shell commands cannot write.
    pub sandboxed_ask: bool,
}

impl Default for RuntimeCapabilities {
    fn default() -> Self {
        Self {
            permissions: PermissionModes::Fixed(|_| false),
            default_mode: Cow::Borrowed("acceptEdits"),
            access: None,
            receipts: PromptReceipts::Unsupported,
            sandboxed_ask: false,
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

    /// The mode a read-only session runs in, `None` without one. `Ask` answers
    /// questions; `Plan` also reads only, but pushes for a plan to approve.
    pub fn read_only_mode(&self) -> Option<RuntimePermissionMode> {
        [RuntimePermissionMode::Ask, RuntimePermissionMode::Plan]
            .into_iter()
            .find(|mode| self.supports_permission_mode(mode))
    }

    /// Whether `mode` runs in the sandbox of `sandboxed_ask`.
    pub fn is_sandboxed(&self, mode: &RuntimePermissionMode) -> bool {
        self.sandboxed_ask && *mode == RuntimePermissionMode::Ask
    }

    pub fn read_only_guarantee(&self) -> ReadOnlyGuarantee {
        match self.read_only_mode() {
            Some(mode) if self.is_sandboxed(&mode) => ReadOnlyGuarantee::Sandbox,
            Some(_) => ReadOnlyGuarantee::Mode,
            None => ReadOnlyGuarantee::Instructions,
        }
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

#[cfg(test)]
mod tests {
    use super::*;

    fn capabilities(modes: &[RuntimePermissionMode], sandboxed_ask: bool) -> RuntimeCapabilities {
        RuntimeCapabilities {
            permissions: PermissionModes::Mapped(modes.to_vec()),
            sandboxed_ask,
            ..Default::default()
        }
    }

    #[test]
    fn a_read_only_session_prefers_answering_over_planning() {
        use RuntimePermissionMode::{Ask, Default as Edit, Plan};
        let both = capabilities(&[Edit, Plan, Ask], false);
        assert_eq!(both.read_only_mode(), Some(Ask));
        assert_eq!(both.read_only_guarantee(), ReadOnlyGuarantee::Mode);
        let plan = capabilities(&[Edit, Plan], true);
        assert_eq!(plan.read_only_mode(), Some(Plan));
        // The sandbox is the one of Ask: planning is not covered by it.
        assert_eq!(plan.read_only_guarantee(), ReadOnlyGuarantee::Mode);
        assert_eq!(
            capabilities(&[Ask], true).read_only_guarantee(),
            ReadOnlyGuarantee::Sandbox
        );
        let neither = capabilities(&[Edit], true);
        assert_eq!(neither.read_only_mode(), None);
        assert_eq!(
            neither.read_only_guarantee(),
            ReadOnlyGuarantee::Instructions
        );
    }
}
