//! The quota object external connectors send, checked before it is shown.

use serde_json::Value;

use super::QuotaSnapshot;

const MAX_WINDOWS: usize = 32;
const MAX_TEXT_CHARS: usize = 80;
const MAX_MODEL_KEYS: usize = 32;
/// 2000 to 2100, in Unix seconds: milliseconds are the likely mistake.
const RESETS: std::ops::Range<i64> = 946_684_800..4_102_444_800;

impl QuotaSnapshot {
    /// Read a connector's quota object (`docs/PROVIDER_SPEC/PROVIDER_PACKAGE.md`),
    /// or say which rule it breaks.
    pub fn from_wire(value: &Value) -> Result<Self, String> {
        let mut quota: Self =
            serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
        if quota.windows.len() > MAX_WINDOWS {
            return Err(format!("more than {MAX_WINDOWS} windows"));
        }
        let mut ids = std::collections::HashSet::new();
        for window in &mut quota.windows {
            check_text("window id", &window.id)?;
            if !ids.insert(window.id.clone()) {
                return Err(format!("duplicate window id {:?}", window.id));
            }
            if let Some(scope) = &window.scope {
                check_text("window scope", scope)?;
            }
            if window.model_keys.len() > MAX_MODEL_KEYS {
                return Err(format!("more than {MAX_MODEL_KEYS} model keys"));
            }
            for key in &window.model_keys {
                check_text("model key", key)?;
            }
            if let Some(at) = window.resets_at.filter(|at| !RESETS.contains(at)) {
                return Err(format!("resets_at {at} is not a time in Unix seconds"));
            }
            if let Some(used) = window.used_percent {
                if !used.is_finite() || used < 0.0 {
                    return Err(format!("used_percent {used} is not a percentage"));
                }
                window.used_percent = Some(used.min(100.0));
            }
        }
        for text in [
            quota.plan.as_deref(),
            quota
                .credits
                .as_ref()
                .and_then(|credits| credits.balance.as_deref()),
        ]
        .into_iter()
        .flatten()
        {
            check_text("text", text)?;
        }
        Ok(quota)
    }
}

fn check_text(what: &str, text: &str) -> Result<(), String> {
    let valid = !text.trim().is_empty()
        && text.chars().count() <= MAX_TEXT_CHARS
        && !text.chars().any(char::is_control);
    if valid {
        Ok(())
    } else {
        Err(format!(
            "{what} {text:?} must be 1-{MAX_TEXT_CHARS} printable characters"
        ))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn only_the_window_id_is_required() {
        let quota = QuotaSnapshot::from_wire(&json!({ "windows": [{ "id": "weekly" }] })).unwrap();
        assert_eq!(quota.windows[0].used_percent, None);
        assert!(!quota.windows[0].reached);
        let full = json!({ "windows": [{ "id": "weekly", "used_percent": 104.2 }] });
        let quota = QuotaSnapshot::from_wire(&full).unwrap();
        assert_eq!(quota.windows[0].used_percent, Some(100.0));
    }

    #[test]
    fn refuses_what_the_interface_could_not_show() {
        for (quota, reason) in [
            (json!({}), "missing field `windows`"),
            (json!({ "windows": [{ "id": " " }] }), "window id"),
            (
                json!({ "windows": [{ "id": "a" }, { "id": "a" }] }),
                "duplicate",
            ),
            (
                json!({ "windows": [{ "id": "a", "used_percent": -1 }] }),
                "not a percentage",
            ),
            (
                json!({ "windows": [{ "id": "a", "scope": "x\ny" }] }),
                "window scope",
            ),
            (
                json!({ "windows": [{ "id": "a", "resets_at": "tomorrow" }] }),
                "invalid type",
            ),
            (
                json!({ "windows": [{ "id": "a", "resets_at": 1_798_000_000_000_i64 }] }),
                "Unix seconds",
            ),
        ] {
            let error = QuotaSnapshot::from_wire(&quota).unwrap_err();
            assert!(error.contains(reason), "{error}");
        }
    }
}
