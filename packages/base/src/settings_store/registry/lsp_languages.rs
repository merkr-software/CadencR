//! `editor_lsp_languages`: the servers chosen per language, stored as a JSON object:
//! `{"rust":{"primary":"rust-analyzer","linters":["clippy"]}}`.

use cadencr_plugin_core::plugin::is_hyphenated_id;

use crate::shared::json_input;

/// The registry's limit for a language server id.
const MAX_SERVER_ID_BYTES: usize = 128;

fn is_server_id(id: &str) -> bool {
    is_hyphenated_id(id, MAX_SERVER_ID_BYTES)
}

/// Validate dynamic ids and role fields without fixing the set of marketplace servers.
pub(super) fn is_valid(text: &str) -> bool {
    let Ok(languages) = json_input::object(text, json_input::MAX_SETTING_BYTES) else {
        return false;
    };
    languages.iter().all(|(id, fields)| {
        !id.is_empty()
            && fields.as_object().is_some_and(|fields| {
                fields.iter().all(|(key, value)| match key.as_str() {
                    "primary" => value.is_null() || value.as_str().is_some_and(is_server_id),
                    "linters" => value.as_array().is_some_and(|ids| {
                        ids.iter().all(|id| id.as_str().is_some_and(is_server_id))
                    }),
                    _ => false,
                })
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preferences_allow_dynamic_ids_but_reject_unsupported_fields() {
        assert!(is_valid(
            r#"{"futurelang":{"primary":"custom-server","linters":["custom-lint"]}}"#
        ));
        assert!(!is_valid(r#"{"futurelang":{"command":"sh"}}"#));
        assert!(!is_valid(r#"{"futurelang":{"primary":"../escape"}}"#));
        assert!(!is_valid(r#"{"futurelang":{"linters":[null]}}"#));
    }
}
