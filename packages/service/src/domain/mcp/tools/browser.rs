use crate::domain::mcp::loopback::is_loopback_host;
use reqwest::Url;

/// Service → desktop bridge command closing every browser tab of one feature
/// scope (`project_archive_session`'s browser cleanup). Deliberately absent
/// from `BROWSER_TOOL_NAMES`: the browser MCP server refuses it, so agents
/// can only reach it through the archive tool's own checks.
pub const BROWSER_CLOSE_SCOPE_TABS: &str = "browser_close_scope_tabs";

pub fn is_localhost_automation_url(raw_url: &str) -> bool {
    let Ok(url) = Url::parse(raw_url) else {
        return false;
    };
    matches!(url.scheme(), "http" | "https") && is_loopback_host(url.host_str())
}

pub fn open_url_allowed(target_url: &str) -> Result<(), String> {
    // The desktop additionally denies its own runtime origins and aliases.
    if is_localhost_automation_url(target_url) {
        Ok(())
    } else {
        Err(
            "Browser MCP can open only localhost web URLs outside Cadencr's own origins."
                .to_string(),
        )
    }
}

/// Validates the target of `browser_open_external_url`: any web (`http`/`https`)
/// URL, remote or local. Non-web schemes (`file:`, `javascript:`, …) are
/// rejected. The desktop also rejects Cadencr's own runtime origins.
pub fn external_open_url_allowed(target_url: &str) -> Result<(), String> {
    match Url::parse(target_url) {
        Ok(url) if matches!(url.scheme(), "http" | "https") => Ok(()),
        Ok(url) => Err(format!(
            "browser_open_external_url supports only http(s) URLs, not {}:// URLs.",
            url.scheme()
        )),
        Err(_) => Err("browser_open_external_url requires a valid http(s) URL.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::{external_open_url_allowed, is_localhost_automation_url};

    #[test]
    fn localhost_policy_allows_loopback_http_and_https() {
        assert!(is_localhost_automation_url("http://localhost:1420"));
        assert!(is_localhost_automation_url("https://localhost:3000"));
        assert!(is_localhost_automation_url("http://127.0.0.1:5005"));
        assert!(is_localhost_automation_url("http://[::1]:5173"));
    }

    #[test]
    fn localhost_policy_denies_remote_file_and_javascript_urls() {
        assert!(!is_localhost_automation_url("https://example.com"));
        assert!(!is_localhost_automation_url("file:///tmp/index.html"));
        assert!(!is_localhost_automation_url("javascript:alert(1)"));
    }

    #[test]
    fn browser_open_url_policy_allows_only_localhost_web_targets() {
        assert!(super::open_url_allowed("http://localhost:3000").is_ok());
        assert!(super::open_url_allowed("file:///tmp/index.html").is_err());
        assert!(super::open_url_allowed("https://example.com").is_err());
    }

    #[test]
    fn external_open_url_policy_allows_web_and_rejects_non_web() {
        assert!(external_open_url_allowed("https://example.com").is_ok());
        assert!(external_open_url_allowed("http://example.com/path").is_ok());
        assert!(external_open_url_allowed("https://localhost:3000").is_ok());
        assert!(external_open_url_allowed("file:///tmp/index.html").is_err());
        assert!(external_open_url_allowed("javascript:alert(1)").is_err());
        assert!(external_open_url_allowed("not a url").is_err());
    }
}
