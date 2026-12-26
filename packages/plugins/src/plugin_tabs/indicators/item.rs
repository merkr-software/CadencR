//! One indicator: an icon from Cadencr's own set, a few characters, a status
//! color and a sentence (`docs/CUSTOM_TABS.md` §4.8).

use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::error::AppError;

/// Like a tab's badge: a count or a short word.
pub const MAX_TEXT_CHARS: usize = 4;
pub const MAX_TOOLTIP_CHARS: usize = 200;

/// What an indicator is about. Cadencr draws it, so it follows the theme and
/// reads the same from one plugin to another; `INDICATOR_ICONS` of
/// `@cadencr/tab-sdk` lists the same names.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "kebab-case")]
pub enum PluginIndicatorIcon {
    Check,
    X,
    Alert,
    Info,
    Question,
    Clock,
    Hourglass,
    Play,
    Pause,
    Stop,
    Refresh,
    Bug,
    Test,
    Build,
    Rocket,
    Package,
    Tag,
    Commit,
    Branch,
    PullRequest,
    Merge,
    Message,
    Bell,
    Mail,
    User,
    Users,
    Eye,
    Server,
    Database,
    Cloud,
    Globe,
    Terminal,
    Activity,
    Gauge,
    Zap,
    File,
    Folder,
    List,
    Link,
    Lock,
    Shield,
    Star,
    Flag,
    Calendar,
    Money,
}

/// The status color of an indicator.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PluginIndicatorTone {
    #[default]
    Neutral,
    Info,
    Success,
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct PluginIndicator {
    pub icon: PluginIndicatorIcon,
    /// At most 4 characters; without it, the icon alone.
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub tone: PluginIndicatorTone,
    /// One sentence shown on hover, at most 200 characters.
    #[serde(default)]
    pub tooltip: Option<String>,
}

impl PluginIndicator {
    /// The same indicator, its text and sentence each one bounded line.
    pub(super) fn checked(self) -> Result<Self, AppError> {
        Ok(Self {
            text: one_line("text", self.text, MAX_TEXT_CHARS)?,
            tooltip: one_line("tooltip", self.tooltip, MAX_TOOLTIP_CHARS)?,
            ..self
        })
    }
}

/// One line of at most `max` characters; blank reads as absent.
fn one_line(field: &str, value: Option<String>, max: usize) -> Result<Option<String>, AppError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let line = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() > max {
        return Err(AppError::BadRequest(format!(
            "an indicator's {field} holds at most {max} characters"
        )));
    }
    if line.chars().any(char::is_control) {
        return Err(AppError::BadRequest(format!(
            "an indicator's {field} cannot hold control characters"
        )));
    }
    Ok((!line.is_empty()).then_some(line))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asked(text: &str, tooltip: &str) -> Result<PluginIndicator, AppError> {
        PluginIndicator {
            icon: PluginIndicatorIcon::PullRequest,
            text: Some(text.into()),
            tone: PluginIndicatorTone::Info,
            tooltip: Some(tooltip.into()),
        }
        .checked()
    }

    #[test]
    fn text_and_tooltip_are_one_bounded_line() {
        assert!(asked("éé⚠︎", "").is_ok());
        let shown = asked("  ", " two\n lines ").unwrap();
        assert_eq!(
            (shown.text, shown.tooltip.as_deref()),
            (None, Some("two lines"))
        );
        for refused in [
            asked("12345", ""),
            asked("1", &"x".repeat(MAX_TOOLTIP_CHARS + 1)),
            asked("\u{7}", ""),
        ] {
            assert!(matches!(refused, Err(AppError::BadRequest(_))));
        }
    }

    #[test]
    fn only_the_icon_is_required_and_it_is_one_of_cadencrs() {
        let parse = |json: &str| serde_json::from_str::<PluginIndicator>(json);
        let bare = parse(r#"{"icon": "pull-request"}"#).unwrap();
        assert_eq!(bare.icon, PluginIndicatorIcon::PullRequest);
        assert_eq!((bare.text, bare.tone), (None, PluginIndicatorTone::Neutral));
        for refused in [
            r#"{"text": "3"}"#,
            r#"{"icon": "<svg/>"}"#,
            r##"{"icon": "check", "tone": "#f00"}"##,
            r#"{"icon": "check", "size": 3}"#,
        ] {
            assert!(parse(refused).is_err(), "{refused}");
        }
    }
}
