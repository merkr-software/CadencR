use std::path::Path;

use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::domain::agents::providers::{
    canonical_provider_or_error, provider_alias_metadata, provider_catalog_entries_live_for_cwd,
    valid_provider_ids,
};
use crate::domain::agents::runtime::{ModelCatalogEntry, ProviderCatalogEntry};
use crate::error::AppError;

/// Past this many models, the default answer lists only a catalog's default
/// model: an OpenCode catalog alone can run to hundreds.
const COMPACT_MODEL_LIMIT: usize = 30;

const SPAWN_TIP: &str = "Use canonical provider/model ids in project_spawn_session. Set thinking_level to one of the selected model's thinking_levels. When omitted, CadencR reuses that provider/model pair's last user-selected level, then its default_thinking_level. Providers driven by a configuration profile skip that default and keep the profile's own level; if there is no default either, the field stays unset so the CLI applies its native default.";

/// Which providers and models `project_list_agent_providers` lists. With
/// neither field, every provider, each long catalog cut to its default model;
/// `provider` lists that one provider in full, and `query` the models whose id
/// or label contains a text. The control endpoint trims both.
#[derive(Debug, Default, Deserialize)]
pub struct ProvidersView {
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
}

/// How many of a provider's (matching) models the answer lists.
#[derive(Clone, Copy)]
enum Listing {
    /// `provider` was named: all of them.
    Full,
    /// `query` alone: the first `COMPACT_MODEL_LIMIT`, and only providers
    /// with a match.
    Matches,
    /// Neither: a long catalog is cut to its default model.
    Compact,
}

/// `project_list_agent_providers`' answer for a project at `cwd`. Built by the
/// service (see `project_control::list_agent_providers`): only its catalog
/// caches and CLI path settings say what the UI sees.
pub async fn agent_providers_doc(
    read_pool: &SqlitePool,
    cwd: &Path,
    view: &ProvidersView,
) -> Result<Value, AppError> {
    let provider = view
        .provider
        .as_deref()
        .map(canonical_provider_or_error)
        .transpose()
        .map_err(|error| AppError::BadRequest(error.to_string()))?;
    let query = view.query.as_deref().map(str::to_lowercase);
    let listing = match (&provider, &query) {
        (Some(_), _) => Listing::Full,
        (None, Some(_)) => Listing::Matches,
        (None, None) => Listing::Compact,
    };
    let catalogs = provider_catalog_entries_live_for_cwd(read_pool, Some(cwd), None).await;
    let providers = catalogs
        .into_iter()
        .filter(|catalog| provider.as_ref().is_none_or(|id| &catalog.id == id))
        .filter_map(|catalog| provider_doc(catalog, query.as_deref(), listing))
        .collect::<Vec<_>>();

    Ok(json!({
        "valid_provider_ids": valid_provider_ids(),
        "providers": providers,
        "spawn_tip": SPAWN_TIP,
    }))
}

/// One provider's entry, or `None` when a query alone matches none of its
/// models.
fn provider_doc(
    catalog: ProviderCatalogEntry,
    query: Option<&str>,
    listing: Listing,
) -> Option<Value> {
    let matches = catalog
        .models
        .iter()
        .filter(|model| query.is_none_or(|query| model_matches(model, query)))
        .collect::<Vec<_>>();
    if matches.is_empty() && matches!(listing, Listing::Matches) {
        return None;
    }
    let (models, more_models) = listed_models(&catalog, matches, listing);
    let metadata = provider_alias_metadata(&catalog.id);
    let aliases = metadata
        .as_ref()
        .map(|metadata| {
            metadata
                .aliases
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let model_guidance = metadata
        .map(|metadata| metadata.model_guidance.into_owned())
        .unwrap_or_else(|| "Use model ids from this provider's catalog.".to_string());

    let mut doc = json!({
        "id": catalog.id,
        "label": catalog.label,
        "status": catalog.status,
        "aliases": aliases,
        "model_guidance": model_guidance,
        "default_model": catalog.default_model,
    });
    insert_some(&mut doc, "status_message", catalog.status_message);
    insert_some(&mut doc, "refresh_error", catalog.refresh_error);
    insert_some(&mut doc, "more_models", more_models);
    doc["models"] = models;
    Some(doc)
}

/// The models `listing` keeps out of `matches`, and the hint naming how to
/// list the ones it leaves out.
fn listed_models(
    catalog: &ProviderCatalogEntry,
    mut matches: Vec<&ModelCatalogEntry>,
    listing: Listing,
) -> (Value, Option<String>) {
    let found = matches.len();
    let hint = match listing {
        Listing::Full => None,
        Listing::Matches if found > COMPACT_MODEL_LIMIT => {
            matches.truncate(COMPACT_MODEL_LIMIT);
            Some(format!(
                "{} more models match. Narrow the query, or pass provider \"{}\" to list them all.",
                found - matches.len(),
                catalog.id
            ))
        }
        Listing::Compact if found > COMPACT_MODEL_LIMIT => {
            matches.retain(|model| catalog.default_model.as_ref() == Some(&model.id));
            Some(format!(
                "{} more models. Pass query to list the ids and labels containing a text, or provider \"{}\" to list them all.",
                found - matches.len(),
                catalog.id
            ))
        }
        Listing::Matches | Listing::Compact => None,
    };
    (matches.into_iter().map(model_doc).collect(), hint)
}

fn model_matches(model: &ModelCatalogEntry, query: &str) -> bool {
    model.id.to_lowercase().contains(query) || model.label.to_lowercase().contains(query)
}

/// A model's id and the thinking controls it advertises; unknown capabilities
/// are left out rather than listed as null.
fn model_doc(model: &ModelCatalogEntry) -> Value {
    let mut doc = json!({ "id": model.id });
    if model.label != model.id {
        doc["label"] = json!(model.label);
    }
    insert_some(&mut doc, "supports_thinking", model.supports_effort);
    insert_some(
        &mut doc,
        "thinking_levels",
        model.supported_effort_levels.clone(),
    );
    insert_some(
        &mut doc,
        "default_thinking_level",
        model.default_effort_level.clone(),
    );
    doc
}

fn insert_some<T: serde::Serialize>(doc: &mut Value, key: &str, value: Option<T>) {
    if let Some(value) = value {
        doc[key] = json!(value);
    }
}

#[cfg(test)]
mod tests {
    use super::{agent_providers_doc, provider_doc, Listing, ProvidersView, COMPACT_MODEL_LIMIT};
    use crate::domain::agents::runtime::{ModelCatalogEntry, ProviderCatalogEntry, ProviderStatus};

    fn catalog(models: Vec<ModelCatalogEntry>, default_model: &str) -> ProviderCatalogEntry {
        ProviderCatalogEntry {
            id: "codex_cli".to_string(),
            label: "Codex".to_string(),
            icon_data: None,
            status: ProviderStatus::Available,
            status_message: None,
            refresh_error: None,
            models,
            modes: Vec::new(),
            access_modes: Vec::new(),
            default_model: Some(default_model.to_string()),
        }
    }

    #[test]
    fn provider_doc_exposes_model_advertised_thinking_levels() {
        let doc = provider_doc(
            catalog(
                vec![ModelCatalogEntry {
                    id: "gpt-future".to_string(),
                    label: "GPT Future".to_string(),
                    description: None,
                    supports_effort: Some(true),
                    supported_effort_levels: Some(vec![
                        "low".to_string(),
                        "future-deep".to_string(),
                    ]),
                    default_effort_level: Some("low".to_string()),
                    supports_adaptive_thinking: None,
                    supports_fast_mode: None,
                    supports_auto_mode: None,
                }],
                "gpt-future",
            ),
            None,
            Listing::Compact,
        )
        .unwrap();

        assert_eq!(doc["models"][0]["id"], "gpt-future");
        assert_eq!(doc["models"][0]["supports_thinking"], true);
        assert_eq!(doc["models"][0]["thinking_levels"][1], "future-deep");
        assert_eq!(doc["models"][0]["default_thinking_level"], "low");
    }

    #[test]
    fn provider_doc_leaves_out_unknown_thinking_capabilities() {
        let doc = provider_doc(
            catalog(
                vec![ModelCatalogEntry::alias("custom-model", "custom-model")],
                "custom-model",
            ),
            None,
            Listing::Compact,
        )
        .unwrap();

        let model = doc["models"][0].as_object().unwrap();
        assert_eq!(model.keys().collect::<Vec<_>>(), ["id"]);
        assert!(doc.get("refresh_error").is_none());
    }

    fn ids(doc: &serde_json::Value) -> Vec<&str> {
        doc["models"]
            .as_array()
            .unwrap()
            .iter()
            .map(|model| model["id"].as_str().unwrap())
            .collect()
    }

    #[test]
    fn a_long_catalog_lists_its_default_model_until_asked_for_more() {
        let models = (0..=COMPACT_MODEL_LIMIT)
            .map(|index| ModelCatalogEntry::alias(format!("vendor/model-{index}"), "Model"))
            .collect::<Vec<_>>();
        let long = catalog(models, "vendor/model-7");

        let compact = provider_doc(long.clone(), None, Listing::Compact).unwrap();
        assert_eq!(ids(&compact), ["vendor/model-7"]);
        assert!(compact["more_models"]
            .as_str()
            .unwrap()
            .starts_with(&format!("{COMPACT_MODEL_LIMIT} more models.")));

        let full = provider_doc(long, None, Listing::Full).unwrap();
        assert_eq!(ids(&full).len(), COMPACT_MODEL_LIMIT + 1);
        assert!(full.get("more_models").is_none());
    }

    /// A query lists at most `COMPACT_MODEL_LIMIT` matches and leaves out the
    /// providers it does not match, unless that provider was named.
    #[test]
    fn a_query_lists_a_bounded_set_of_matches() {
        let models = (0..=COMPACT_MODEL_LIMIT)
            .map(|index| ModelCatalogEntry::alias(format!("vendor/model-{index}"), "Model"))
            .collect::<Vec<_>>();
        let long = catalog(models, "vendor/model-7");

        // `agent_providers_doc` lowercases the query before matching.
        let one = provider_doc(long.clone(), Some("model-30"), Listing::Matches).unwrap();
        assert_eq!(ids(&one), ["vendor/model-30"]);
        assert!(one.get("more_models").is_none());

        let many = provider_doc(long.clone(), Some("vendor/"), Listing::Matches).unwrap();
        assert_eq!(ids(&many).len(), COMPACT_MODEL_LIMIT);
        assert!(many["more_models"]
            .as_str()
            .unwrap()
            .starts_with("1 more models match."));

        assert!(provider_doc(long.clone(), Some("absent"), Listing::Matches).is_none());
        let named = provider_doc(long, Some("absent"), Listing::Full).unwrap();
        assert!(ids(&named).is_empty());
    }

    #[tokio::test]
    async fn an_unknown_provider_is_refused_before_any_probe() {
        let pool = sqlx::SqlitePool::connect("sqlite::memory:").await.unwrap();
        let view = ProvidersView {
            provider: Some("not_a_provider".to_string()),
            query: None,
        };

        let error = agent_providers_doc(&pool, std::path::Path::new("/tmp"), &view)
            .await
            .unwrap_err();

        assert!(error.to_string().contains("claude_code"), "{error}");
    }
}
