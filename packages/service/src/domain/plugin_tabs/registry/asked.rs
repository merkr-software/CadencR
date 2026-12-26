//! What a tab asks the user to accept, and the plugin the answer holds for.

use cadencr_plugin_core::tab::TabManifest;

use super::super::consent::{Asked, PluginKey};
use super::super::managed::storage::ManagedFacts;
use super::{LocalTab, PendingTab};
use crate::error::AppError;

impl PendingTab {
    /// The hash accepting it records; `None` when its manifest is invalid.
    pub fn permissions_hash(&self) -> Option<String> {
        self.asked().map(|asked| asked.permissions_hash())
    }

    /// What accepting it allows; `None` when its manifest is invalid.
    pub fn asked(&self) -> Option<Asked<'_>> {
        let manifest = self.report.valid_manifest()?;
        Some(self.managed.facts.asked(manifest))
    }
}

impl LocalTab {
    /// Hash of the current permissions and origins (see `plugin-core::tab::hash`),
    /// a marketplace tab's signed backend digest included; `None` when
    /// `tab.json` could not be parsed.
    pub fn permissions_hash(&self) -> Option<String> {
        self.asked().map(|asked| asked.permissions_hash())
    }

    /// What its current manifest asks the user to accept; `None` when
    /// `tab.json` could not be parsed.
    pub fn asked(&self) -> Option<Asked<'_>> {
        self.manifest().map(|manifest| self.asked_by(manifest))
    }

    /// [`Self::asked`] of a tab that may run: refuses what [`Self::require_valid`] does.
    pub fn require_asked(&self) -> Result<Asked<'_>, AppError> {
        self.require_valid()
            .map(|(manifest, _)| self.asked_by(manifest))
    }

    pub(super) fn asked_by<'a>(&'a self, manifest: &'a TabManifest) -> Asked<'a> {
        Asked {
            manifest,
            backend_digest: self.facts().and_then(ManagedFacts::backend_digest),
            plugin: self.plugin(),
        }
    }

    /// The plugin of several parts it belongs to, built here or installed:
    /// what one of its parts is allowed, the others are too.
    pub fn plugin(&self) -> Option<PluginKey> {
        match &self.bundle {
            Some(bundle) => Some(PluginKey::local(bundle)),
            None => self.facts().and_then(ManagedFacts::plugin_key),
        }
    }
}
