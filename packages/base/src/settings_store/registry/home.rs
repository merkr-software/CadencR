//! What the Home tab of a conversation shows, and in which order.
//! The sections mirror `packages/desktop/src/lib/home/home-sections.ts`.

use super::{SettingSpec, ValueKind};

const HOME_SECTIONS: &[&str] = &[
    "status",
    "changes",
    "pull-requests",
    "tasks",
    "agents",
    "objects",
    "branches",
    "resources",
    "ports",
    "plugins",
    "schedules",
    "messages",
];

/// Spec for a Home tab key, or `None` for any other key.
pub(super) fn home_spec(key: &str) -> Option<SettingSpec> {
    let default = match key {
        "home_section_order" => {
            "status,changes,pull-requests,tasks,agents,objects,branches,resources,ports,plugins,\
             schedules,messages"
        }
        // The agent's pane is right beside, with the messages in full.
        "home_hidden_sections" => "messages",
        _ => return None,
    };
    Some(SettingSpec::new(
        ValueKind::IdList(HOME_SECTIONS),
        Some(default),
    ))
}

#[cfg(test)]
mod tests {
    use super::super::workspace_spec;
    use super::HOME_SECTIONS;
    use crate::settings_allowlist::is_workspace_key_allowed;

    #[test]
    fn home_sections_are_writable_ordered_and_hidden_by_id() {
        let order = workspace_spec("home_section_order").unwrap();
        assert_eq!(order.default, Some(HOME_SECTIONS.join(",").as_str()));
        let hidden = workspace_spec("home_hidden_sections").unwrap();
        assert_eq!(hidden.default, Some("messages"));
        assert!(hidden.is_valid(""), "every section can show");
        for (key, spec) in [
            ("home_section_order", order),
            ("home_hidden_sections", hidden),
        ] {
            assert!(is_workspace_key_allowed(key), "{key} must be writable");
            assert!(spec.is_valid("tasks,agents"));
            assert!(!spec.is_valid("tasks,tasks"));
            assert!(!spec.is_valid("weather"));
        }
    }
}
