//! The browser of the desktop app, as the service reaches it: through the
//! loopback bridge the app registers.

use std::collections::HashMap;
use std::sync::{Arc, RwLock};

use serde::Deserialize;
use serde_json::json;

use super::tools::browser::BROWSER_CLOSE_SCOPE_TABS;
use super::tools::browser_bridge::{BrowserBridgeClient, BrowserBridgeRequest};
use super::tools::browser_bridge_config::BrowserBridgeConfig;
use super::tools::browser_bridge_scope::scoped_to_feature;

#[derive(Deserialize)]
struct ClosedScopeTabs {
    closed_tabs: u64,
}

/// The bridge of the connected desktop app, none before one registers.
///
/// In packaged builds its address and launch token come from the environment
/// of the service; in dev runs the app registers them once the
/// independently-started service is reachable.
#[derive(Clone)]
pub struct DesktopBrowser {
    bridge: Arc<RwLock<Option<BrowserBridgeConfig>>>,
}

impl DesktopBrowser {
    pub(super) fn new(bridge: Option<BrowserBridgeConfig>) -> Self {
        Self {
            bridge: Arc::new(RwLock::new(bridge)),
        }
    }

    pub fn register(&self, config: BrowserBridgeConfig) -> Result<(), String> {
        let mut bridge = self
            .bridge
            .write()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())?;
        *bridge = Some(config);
        Ok(())
    }

    pub fn is_connected(&self) -> bool {
        matches!(self.config(), Ok(Some(_)))
    }

    /// The environment of a Browser MCP subprocess pinned to `feature_id`;
    /// `None` without a desktop app. Never the desktop's launch token (see
    /// `tools::browser_bridge_scope`).
    pub fn access(&self, feature_id: i64) -> Result<Option<HashMap<String, String>>, String> {
        let bridge = self.config()?;
        Ok(bridge.map(|bridge| HashMap::from(scoped_to_feature(&bridge, feature_id).as_env())))
    }

    /// Close every tab of `feature_id`, whose id is its scope in the browser;
    /// how many there were, or `None` without a desktop app.
    pub async fn close_tabs(&self, feature_id: i64) -> Result<Option<u64>, String> {
        let Some(config) = self.config()? else {
            return Ok(None);
        };
        let request = BrowserBridgeRequest::new(BROWSER_CLOSE_SCOPE_TABS, json!({}), feature_id);
        let response = BrowserBridgeClient::from_config(config)?
            .call(request)
            .await?;
        serde_json::from_str::<ClosedScopeTabs>(&response.text)
            .map(|reply| Some(reply.closed_tabs))
            .map_err(|error| format!("The browser's reply was unreadable: {error}"))
    }

    fn config(&self) -> Result<Option<BrowserBridgeConfig>, String> {
        self.bridge
            .read()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())
            .map(|bridge| bridge.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::security::{BROWSER_BRIDGE_TOKEN_ENV, BROWSER_BRIDGE_URL_ENV};
    use crate::tools::browser_bridge_scope::feature_token;

    #[test]
    fn a_registered_desktop_gives_each_conversation_its_own_token() {
        let browser = DesktopBrowser::new(None);
        assert!(!browser.is_connected());
        assert_eq!(browser.access(42), Ok(None));

        let url = "http://127.0.0.1:4111/browser-bridge";
        let launch = uuid::Uuid::new_v4().to_string();
        let config = BrowserBridgeConfig::from_raw(url, &launch).unwrap();
        browser.register(config).unwrap();
        assert!(browser.is_connected());
        for feature_id in [42, 43] {
            let env = browser.access(feature_id).unwrap().unwrap();
            assert_eq!(env[BROWSER_BRIDGE_URL_ENV], url);
            assert_eq!(
                env[BROWSER_BRIDGE_TOKEN_ENV],
                feature_token(&launch, feature_id)
            );
        }
    }
}
