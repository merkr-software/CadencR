//! One reading of a plugin's saved settings, and what they allow.
//!
//! The relay decides from a single [`Settings`]: the origins the user chose,
//! the secrets and where each may go come from the same rows. Reading them one
//! by one would let a save made in between pair a secret with the address of
//! another server.

use std::collections::BTreeMap;

use cadencr_plugin_core::tab::{TabConfigField, TabConfigFieldType, TabManifest};
use serde_json::{json, Value};
use sqlx::SqliteExecutor;

use crate::error::AppError;

/// Setting values by field key.
pub(super) type Values = BTreeMap<String, Value>;

/// A stored value, whether it was saved as a secret, and the origin it was
/// saved for (the `origin` column's meaning is in its migration).
pub(super) struct Stored {
    pub value: Value,
    pub secret: bool,
    pub origin: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Row {
    project_id: Option<i64>,
    key: String,
    value: String,
    is_secret: bool,
    origin: Option<String>,
}

type StoredValues = BTreeMap<String, Stored>;

/// The secret asked for is for another origin than the request's.
#[derive(Debug, PartialEq, Eq)]
pub struct OtherOrigin;

pub struct Settings<'a> {
    manifest: &'a TabManifest,
    global: StoredValues,
    /// Empty without a project.
    project: StoredValues,
}

impl<'a> Settings<'a> {
    /// The stored global values and, when `project_id` is given, that
    /// project's, in one query.
    pub async fn load(
        executor: impl SqliteExecutor<'_>,
        plugin_id: &str,
        manifest: &'a TabManifest,
        project_id: Option<i64>,
    ) -> Result<Self, AppError> {
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT project_id, key, value, is_secret, origin FROM plugin_tab_config \
             WHERE plugin_id = ? AND (project_id IS NULL OR project_id = ?)",
        )
        .bind(plugin_id)
        .bind(project_id)
        .fetch_all(executor)
        .await?;
        let mut settings = Self {
            manifest,
            global: StoredValues::new(),
            project: StoredValues::new(),
        };
        for row in rows {
            let stored = Stored {
                value: parse_stored(&row.key, &row.value)?,
                secret: row.is_secret,
                origin: row.origin,
            };
            match row.project_id {
                None => settings.global.insert(row.key, stored),
                Some(_) => settings.project.insert(row.key, stored),
            };
        }
        Ok(settings)
    }

    /// Non-secret values: project over global over declared defaults. Secrets
    /// (declared or saved as one), undeclared stored keys and origins the user
    /// did not agree to are omitted.
    pub fn values(&self) -> Values {
        let mut resolved = Values::new();
        for field in &self.manifest.configuration {
            let value = match field.field_type {
                TabConfigFieldType::Secret => continue,
                TabConfigFieldType::Origin => self.agreed_origin(field).map(|origin| json!(origin)),
                _ => plain(&self.project, &field.key)
                    .or_else(|| plain(&self.global, &field.key))
                    .or(field.default.as_ref())
                    .cloned(),
            };
            if let Some(value) = value.filter(|value| field.accepts(value)) {
                resolved.insert(field.key.clone(), value);
            }
        }
        resolved
    }

    /// Every origin the plugin may reach: the manifest's, and the ones the
    /// user chose.
    pub fn allowed_origins(&self) -> Vec<String> {
        let chosen = self
            .manifest
            .origin_fields()
            .filter_map(|field| self.agreed_origin(field));
        let declared = self.manifest.allowed_origins().iter().map(String::as_str);
        declared.chain(chosen).map(str::to_string).collect()
    }

    /// The plaintext of secret `key` for a request to `target`, for
    /// server-side substitution only. `None` when it is unset, not a declared
    /// secret, or was saved for another server than the one its field now
    /// names: the user then has to enter it again.
    pub fn secret_for(&self, key: &str, target: &str) -> Result<Option<&str>, OtherOrigin> {
        let Some(field) = self
            .manifest
            .configuration
            .iter()
            .find(|field| field.key == key && field.field_type == TabConfigFieldType::Secret)
        else {
            return Ok(None);
        };
        if self
            .binding(field)
            .is_some_and(|bound| bound != Some(target))
        {
            return Err(OtherOrigin);
        }
        let Some(stored) = self.project.get(key).or_else(|| self.global.get(key)) else {
            return Ok(None);
        };
        if !self.still_usable(field, stored) {
            return Ok(None);
        }
        // Saved for one origin by a version whose field named it.
        if stored
            .origin
            .as_deref()
            .is_some_and(|saved| saved != target)
        {
            return Err(OtherOrigin);
        }
        Ok(stored.value.as_str())
    }

    /// The stored values of one scope as the settings form shows them: set
    /// secrets (declared or saved as one) become `{ "is_set": true }`, and
    /// what the user must enter again is left out.
    pub(super) fn masked(&self, scope: Scope) -> Values {
        let stored = match scope {
            Scope::Global => &self.global,
            Scope::Project => &self.project,
        };
        stored
            .iter()
            .filter_map(|(key, stored)| {
                let field = self
                    .manifest
                    .configuration
                    .iter()
                    .find(|field| field.key == *key)?;
                let value = match field.field_type {
                    TabConfigFieldType::Secret if !self.still_usable(field, stored) => return None,
                    TabConfigFieldType::Secret => json!({ "is_set": true }),
                    _ if stored.secret => json!({ "is_set": true }),
                    TabConfigFieldType::Origin => json!(agreed(stored)?),
                    _ => stored.value.clone(),
                };
                Some((key.clone(), value))
            })
            .collect()
    }

    /// The origin the user agreed to for `field`, an `origin` setting.
    pub(super) fn agreed_origin(&self, field: &TabConfigField) -> Option<&str> {
        agreed(
            self.project
                .get(&field.key)
                .or_else(|| self.global.get(&field.key))?,
        )
    }

    /// The one origin `secret` may be sent to; `None` when its field names
    /// none (any origin the plugin may reach). `Some(None)`: it names a
    /// setting that has no value yet, so the secret goes nowhere.
    fn binding(&self, secret: &'a TabConfigField) -> Option<Option<&str>> {
        let bound = secret.origin.as_deref()?;
        let setting = self
            .manifest
            .origin_fields()
            .find(|field| field.key == bound);
        Some(match setting {
            Some(field) => self.agreed_origin(field),
            None => Some(bound),
        })
    }

    /// Whether the stored secret was saved for the origin its field names now.
    /// One saved before the field named any was not entered for this server.
    fn still_usable(&self, field: &'a TabConfigField, stored: &Stored) -> bool {
        self.binding(field)
            .is_none_or(|bound| bound.is_some() && bound == stored.origin.as_deref())
    }
}

#[derive(Clone, Copy)]
pub(super) enum Scope {
    Global,
    Project,
}

/// The stored value of `key` unless it was saved as a secret.
fn plain<'v>(values: &'v StoredValues, key: &str) -> Option<&'v Value> {
    values
        .get(key)
        .filter(|stored| !stored.secret)
        .map(|stored| &stored.value)
}

/// An `origin` setting's value when it is the one the user agreed to: a text
/// the same key held before it was an origin was never shown as a site the
/// plugin would contact.
fn agreed(stored: &Stored) -> Option<&str> {
    let value = stored.value.as_str().filter(|_| !stored.secret)?;
    (stored.origin.as_deref() == Some(value)).then_some(value)
}

fn parse_stored(key: &str, text: &str) -> Result<Value, AppError> {
    serde_json::from_str(text).map_err(|error| {
        AppError::internal(format!(
            "stored custom tab setting `{key}` is not JSON: {error}"
        ))
    })
}
