//! What allowing one part of a plugin changes for its other parts.

use sqlx::SqlitePool;

use super::super::registry;
use super::{consented_all, AllowedAccess, Asked};
use crate::error::AppError;

/// Read before the consent is recorded: a list of the other parts that fails
/// must not report a recorded answer as lost.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Shared {
    /// The parts that waited for the user and no longer do.
    pub allowed: Vec<String>,
    /// The parts whose staged update no longer waits for them.
    pub updates: Vec<PartUpdate>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct PartUpdate {
    pub part: String,
    /// The staged revision's directory name.
    pub revision: String,
}

impl Shared {
    /// What accepting `asked`, listed by tab `tab_id`, changes. Nothing for a
    /// tab that is no plugin's part.
    pub async fn once_accepted(
        pool: &SqlitePool,
        tab_id: &str,
        asked: &Asked<'_>,
    ) -> Result<Self, AppError> {
        let Some(plugin) = &asked.plugin else {
            return Ok(Self::default());
        };
        let consents = consented_all(pool).await?;
        let before = AllowedAccess::of(pool, Some(plugin)).await?;
        let after = before.clone().and(asked);
        let mut shared = Self::default();
        for part in registry::list().await? {
            if part.id == tab_id || part.plugin().as_ref() != Some(plugin) {
                continue;
            }
            let update = part.pending.as_ref().filter(|pending| {
                pending.blocked.is_none()
                    && pending
                        .asked()
                        .is_some_and(|asked| asked.is_accepted(None, &after))
            });
            if let Some(update) = update {
                shared.updates.push(PartUpdate {
                    revision: update.managed.facts.revision.clone(),
                    part: part.id,
                });
                continue;
            }
            let consented = consents.get(&part.id).map(String::as_str);
            let newly_allowed = part.asked().is_some_and(|asked| {
                asked.is_accepted(consented, &after) && !asked.is_accepted(consented, &before)
            });
            if newly_allowed {
                shared.allowed.push(part.id);
            }
        }
        Ok(shared)
    }
}
