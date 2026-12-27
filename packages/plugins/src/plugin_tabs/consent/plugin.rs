//! What the user allowed a plugin of several parts, kept for the plugin.
//!
//! Consent to one part records everything that part asks for
//! ([`TabManifest::access_items`]) under its plugin. Another part asking for
//! nothing more is then consented too, and one asking for more is asked about
//! once, for the whole plugin again. A tab or page that is no plugin's part
//! has no such row: its own permissions hash is all there is.

use std::collections::{HashMap, HashSet};

use cadencr_plugin_core::tab::{AccessItem, TabManifest};
use sqlx::{SqliteConnection, SqlitePool};

use crate::error::AppError;

/// Where a plugin comes from. An id built here and an installed one are two
/// plugins: allowing the first says nothing about the second.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, sqlx::Type)]
#[sqlx(type_name = "TEXT", rename_all = "lowercase")]
pub enum PluginSource {
    Local,
    Marketplace,
}

/// The plugin of several parts a tab or page belongs to.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct PluginKey {
    pub source: PluginSource,
    pub id: String,
}

impl PluginKey {
    pub fn local(id: &str) -> Self {
        Self {
            source: PluginSource::Local,
            id: id.to_owned(),
        }
    }

    pub fn marketplace(id: &str) -> Self {
        Self {
            source: PluginSource::Marketplace,
            id: id.to_owned(),
        }
    }
}

/// What each plugin is allowed, by plugin.
#[derive(Debug, Clone, Default)]
pub struct AllowedAccess(HashMap<PluginKey, HashSet<String>>);

impl AllowedAccess {
    /// Of one plugin; nothing for a tab that is no plugin's part.
    pub async fn of(pool: &SqlitePool, plugin: Option<&PluginKey>) -> Result<Self, AppError> {
        let Some(plugin) = plugin else {
            return Ok(Self::default());
        };
        let access: Vec<String> = sqlx::query_scalar(
            "SELECT access FROM plugin_allowed_access WHERE source = ? AND plugin_id = ?",
        )
        .bind(plugin.source)
        .bind(&plugin.id)
        .fetch_all(pool)
        .await?;
        Ok(Self(HashMap::from([(
            plugin.clone(),
            access.into_iter().collect(),
        )])))
    }

    /// Of every plugin.
    pub async fn all(pool: &SqlitePool) -> Result<Self, AppError> {
        let rows: Vec<(PluginSource, String, String)> =
            sqlx::query_as("SELECT source, plugin_id, access FROM plugin_allowed_access")
                .fetch_all(pool)
                .await?;
        let mut allowed = HashMap::<PluginKey, HashSet<String>>::new();
        for (source, id, access) in rows {
            allowed
                .entry(PluginKey { source, id })
                .or_default()
                .insert(access);
        }
        Ok(Self(allowed))
    }

    /// These, once `asked` is accepted too.
    pub(super) fn and(mut self, asked: &Asked<'_>) -> Self {
        if let Some(plugin) = &asked.plugin {
            let allowed = self.0.entry(plugin.clone()).or_default();
            allowed.extend(asked.access_keys());
        }
        self
    }

    /// What `asked` needs beyond what its plugin is allowed; `None` when its
    /// plugin was never allowed anything, or it has none.
    pub fn missing<'a>(&self, asked: &Asked<'a>) -> Option<Vec<AccessItem<'a>>> {
        let allowed = self.0.get(asked.plugin.as_ref()?)?;
        if allowed.is_empty() {
            return None;
        }
        let mut items = asked.manifest.access_items(asked.backend_digest);
        items.retain(|item| !allowed.contains(&item.key()));
        Some(items)
    }
}

/// What one revision of a tab or page asks the user to accept.
#[derive(Debug, Clone)]
pub struct Asked<'a> {
    pub manifest: &'a TabManifest,
    /// The signed digest of a marketplace tab's backend binary.
    pub backend_digest: Option<&'a str>,
    pub plugin: Option<PluginKey>,
}

impl Asked<'_> {
    pub fn permissions_hash(&self) -> String {
        self.manifest
            .permissions_hash_with_backend_digest(self.backend_digest)
    }

    fn access_keys(&self) -> impl Iterator<Item = String> + '_ {
        let items = self.manifest.access_items(self.backend_digest);
        items.into_iter().map(|item| item.key())
    }

    /// Whether the user accepted all of it: this exact revision's permissions
    /// (`consented`, the hash recorded for the tab), or each of them for its
    /// plugin.
    pub fn is_accepted(&self, consented: Option<&str>, allowed: &AllowedAccess) -> bool {
        consented == Some(self.permissions_hash().as_str())
            || allowed
                .missing(self)
                .is_some_and(|missing| missing.is_empty())
    }
}

/// Allow `asked`'s plugin everything `asked` lists. No-op without a plugin.
pub(super) async fn allow(
    connection: &mut SqliteConnection,
    asked: &Asked<'_>,
) -> Result<(), AppError> {
    let Some(plugin) = &asked.plugin else {
        return Ok(());
    };
    for access in asked.access_keys() {
        sqlx::query(
            "INSERT INTO plugin_allowed_access (source, plugin_id, access) VALUES (?, ?, ?) \
             ON CONFLICT (source, plugin_id, access) DO NOTHING",
        )
        .bind(plugin.source)
        .bind(&plugin.id)
        .bind(access)
        .execute(&mut *connection)
        .await?;
    }
    Ok(())
}

/// Forget what `plugin` was allowed: one created here, or installed while none
/// of its parts is, starts with nothing. Files copied by hand under the id of a
/// plugin deleted here keep what that one was allowed.
pub async fn forget(pool: &SqlitePool, plugin: &PluginKey) -> Result<(), AppError> {
    sqlx::query("DELETE FROM plugin_allowed_access WHERE source = ? AND plugin_id = ?")
        .bind(plugin.source)
        .bind(&plugin.id)
        .execute(pool)
        .await?;
    Ok(())
}
