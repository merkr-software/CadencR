use std::collections::HashMap;

use serde_json::Value;

use crate::error::RegistryError;
use crate::package::identity;

pub(crate) fn validate_continuity(
    previous: &Value,
    candidate: &Value,
) -> Result<(), RegistryError> {
    if timestamp(candidate) <= timestamp(previous) {
        return Err(RegistryError::single(
            "catalog generated_at must strictly increase",
        ));
    }
    let prior_schema = previous
        .get("schema_version")
        .and_then(Value::as_u64)
        .unwrap_or(1);
    let next_schema = candidate
        .get("schema_version")
        .and_then(Value::as_u64)
        .unwrap_or(1);
    if next_schema < prior_schema {
        return Err(RegistryError::single(
            "catalog schema downgrade is forbidden",
        ));
    }
    let next = packages(candidate)
        .iter()
        .filter_map(|value| identity(value).map(|id| (id, value)))
        .collect::<HashMap<_, _>>();
    for prior in packages(previous) {
        let Some(id) = identity(prior) else {
            // Listing media, or an entry of a kind this build does not know:
            // kept verbatim.
            if !packages(candidate).contains(prior) {
                return Err(RegistryError::single(if crate::is_media_entry(prior) {
                    "catalog removes or mutates previous listing media"
                } else {
                    "catalog removes or mutates a previous entry of an unknown kind"
                }));
            }
            continue;
        };
        let label = format!("{}@{}", id.0, id.1);
        let Some(current) = next.get(&id) else {
            return Err(RegistryError::single(format!(
                "catalog removes previous package {label}"
            )));
        };
        let unchanged = if prior_schema == 1 && next_schema == 2 {
            crate::marketplace::kind(current) == "provider"
                && crate::marketplace::body(current) == prior
        } else {
            *current == prior
        };
        if !unchanged {
            return Err(RegistryError::single(format!(
                "catalog mutates previous package {label}"
            )));
        }
    }
    validate_media_continuity(previous, candidate)?;
    crate::provider_handoff::continuity(previous, candidate)?;
    let prior_active = crate::provider_handoff::active_packages(previous)?;
    let next_active = crate::provider_handoff::active_packages(candidate)?;
    let handoffs = crate::provider_handoff::records(candidate)?;
    // Plugin members own their ids like standalone packages.
    let owners = crate::plugin_package::identity_units_of(prior_active)
        .filter_map(|value| identity(value).map(|(id, _)| (id, owner(value))))
        .collect::<HashMap<_, _>>();
    for entry in crate::plugin_package::identity_units_of(next_active) {
        let Some((id, _)) = identity(entry) else {
            continue;
        };
        if owners.get(id).is_some_and(|prior| prior != &owner(entry))
            && !handoffs.iter().any(|record| record.provider_id == id)
        {
            return Err(RegistryError::single(format!(
                "provider {id} changes publisher or source ownership"
            )));
        }
    }
    Ok(())
}

/// Listing media belongs to the version it describes: it is signed together
/// with that version or never, so a previous version never gains media.
fn validate_media_continuity(previous: &Value, candidate: &Value) -> Result<(), RegistryError> {
    let prior = packages(previous);
    for entry in packages(candidate) {
        if !crate::is_media_entry(entry) || prior.contains(entry) {
            continue;
        }
        let Some(target) = crate::media::declared_target(entry) else {
            continue;
        };
        if prior
            .iter()
            .any(|package| identity(package) == Some((&target.id, &target.version)))
        {
            return Err(RegistryError::single(format!(
                "catalog adds listing media to previous package {}@{}",
                target.id, target.version
            )));
        }
    }
    Ok(())
}

fn timestamp(value: &Value) -> &str {
    value["generated_at"].as_str().expect("verified timestamp")
}
fn packages(value: &Value) -> &[Value] {
    value["packages"].as_array().expect("verified packages")
}
fn owner(value: &Value) -> (&str, Option<&str>, Option<&str>) {
    (
        crate::marketplace::kind(value),
        crate::marketplace::body(value)
            .pointer("/host/publisher")
            .and_then(Value::as_str),
        crate::marketplace::descriptor(value)
            .get("repository")
            .and_then(Value::as_str),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn package(version: &str) -> Value {
        let mut value: Value = serde_json::from_str(include_str!(
            "../../../../tooling/marketplace-registry/tests/fixtures/example-provider.json.fixture"
        ))
        .unwrap();
        value["agent"]["version"] = json!(version);
        value
    }

    #[test]
    fn rejects_time_removal_mutation_and_owner_changes() {
        let previous = json!({"generated_at":"2026-01-01T00:00:00Z","packages":[package("1.0.0")]});
        let mut candidate = previous.clone();
        assert!(validate_continuity(&previous, &candidate)
            .unwrap_err()
            .to_string()
            .contains("strictly increase"));
        candidate["generated_at"] = json!("2026-01-02T00:00:00Z");
        candidate["packages"] = json!([]);
        assert!(validate_continuity(&previous, &candidate)
            .unwrap_err()
            .to_string()
            .contains("removes"));
        candidate["packages"] = json!([package("1.0.0")]);
        candidate["packages"][0]["agent"]["name"] = json!("Changed");
        assert!(validate_continuity(&previous, &candidate)
            .unwrap_err()
            .to_string()
            .contains("mutates"));
        candidate["packages"] = json!([package("1.0.0"), package("2.0.0")]);
        candidate["packages"][1]["host"]["publisher"] = json!("other");
        assert!(validate_continuity(&previous, &candidate)
            .unwrap_err()
            .to_string()
            .contains("changes publisher"));
    }
}
