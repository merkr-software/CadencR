use std::borrow::Cow;

use crate::domain::agents::adapter::{RuntimePurpose, RuntimeSpawnConfig};

/// Rides in every turn's system prompt, so every word costs tokens on every
/// model request: keep it to the rules, without examples.
pub(crate) const RICH_MARKDOWN_INSTRUCTION: &str = r#"Format every non-trivial response as ultra-rich GitHub-flavored Markdown:
- `##`/`###` headings for distinct sections, never bold pseudo-headings.
- Lists, numbered steps, tables (comparisons, options, parameters, before/after), blockquotes and task lists rather than prose blocks.
- Fenced code blocks with a language tag for commands, code, JSON, diffs and config; inline code for identifiers, paths, commands, env vars and literal values.
- Embed local images (`.png`, `.jpg`, `.gif`, `.webp`, `.svg`) inline as `![caption](/abs/path/to/image.png)` or a workspace-relative path (wrap paths with spaces in `<...>`), not as a bare path.
- Short paragraphs; no raw HTML."#;

pub(crate) fn response_style_instruction(config: &RuntimeSpawnConfig) -> Option<&'static str> {
    if matches!(config.purpose, Some(RuntimePurpose::AutoName)) {
        return None;
    }
    Some(RICH_MARKDOWN_INSTRUCTION)
}

pub(crate) fn compose_response_style_prompt<'a>(
    config: &'a RuntimeSpawnConfig,
) -> Option<Cow<'a, str>> {
    let style = response_style_instruction(config);
    let base = config.trimmed_system_prompt();

    match (style, base) {
        (Some(style), Some(base)) => Some(Cow::Owned(format!("{style}\n\n{base}"))),
        (Some(style), None) => Some(Cow::Borrowed(style)),
        (None, Some(base)) => Some(Cow::Borrowed(base)),
        (None, None) => None,
    }
}

#[cfg(test)]
mod tests {
    use std::borrow::Cow;

    use super::{
        compose_response_style_prompt, response_style_instruction, RICH_MARKDOWN_INSTRUCTION,
    };
    use crate::domain::agents::adapter::{RuntimePurpose, RuntimeSpawnConfig};

    #[test]
    fn normal_sessions_prepend_rich_markdown_with_image_guidance() {
        let config = RuntimeSpawnConfig {
            system_prompt: Some("Base prompt".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        let prompt = compose_response_style_prompt(&config).unwrap();
        assert!(prompt.starts_with(RICH_MARKDOWN_INSTRUCTION));
        assert!(prompt.contains("![caption](/abs/path/to/image.png)"));
        assert!(prompt.ends_with("Base prompt"));
    }

    #[test]
    fn normal_sessions_borrow_instruction_without_non_blank_base_prompt() {
        for system_prompt in [None, Some("   \n ".to_string())] {
            let config = RuntimeSpawnConfig {
                system_prompt,
                ..RuntimeSpawnConfig::default()
            };
            assert!(matches!(
                compose_response_style_prompt(&config),
                Some(Cow::Borrowed(RICH_MARKDOWN_INSTRUCTION))
            ));
        }
    }

    #[test]
    fn auto_name_skips_response_style_instruction() {
        let with_base = RuntimeSpawnConfig {
            purpose: Some(RuntimePurpose::AutoName),
            system_prompt: Some("  Name this session.  ".to_string()),
            ..RuntimeSpawnConfig::default()
        };
        assert_eq!(response_style_instruction(&with_base), None);
        assert!(matches!(
            compose_response_style_prompt(&with_base),
            Some(Cow::Borrowed("Name this session."))
        ));

        for system_prompt in [None, Some("  \t ".to_string())] {
            let without_base = RuntimeSpawnConfig {
                purpose: Some(RuntimePurpose::AutoName),
                system_prompt,
                ..RuntimeSpawnConfig::default()
            };
            assert_eq!(compose_response_style_prompt(&without_base), None);
        }
    }
}
