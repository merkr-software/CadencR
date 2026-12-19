//! Where the browser bridge listens, and the token it takes.

use super::*;

pub const BROWSER_BRIDGE_URL_ENV: &str = "CADENCR_BROWSER_BRIDGE_URL";
pub const BROWSER_BRIDGE_TOKEN_ENV: &str = "CADENCR_BROWSER_BRIDGE_TOKEN";

#[derive(Clone, Debug)]
pub struct BrowserBridgeConfig {
    pub url: String,
    pub token: String,
}

impl BrowserBridgeConfig {
    pub fn from_raw(url: &str, token: &str) -> Result<Self, String> {
        let parsed =
            Url::parse(url.trim()).map_err(|_| "Browser bridge URL is invalid".to_string())?;
        if parsed.scheme() != "http" || !is_loopback_host(parsed.host_str()) {
            return Err("Browser bridge URL must be an HTTP loopback URL".to_string());
        }
        let token = token.trim().to_string();
        if token.is_empty() {
            return Err("Browser bridge token is required".to_string());
        }
        Ok(Self {
            url: parsed.to_string(),
            token,
        })
    }

    pub fn from_env() -> Option<Self> {
        let url = std::env::var(BROWSER_BRIDGE_URL_ENV).ok()?;
        let token = std::env::var(BROWSER_BRIDGE_TOKEN_ENV).ok()?;
        // The messages name the problem, never the token.
        Self::from_raw(&url, &token)
            .inspect_err(|error| {
                tracing::warn!(%error, "ignoring the browser bridge configured in the environment");
            })
            .ok()
    }

    pub fn as_env(&self) -> [(String, String); 2] {
        [
            (BROWSER_BRIDGE_URL_ENV.to_string(), self.url.clone()),
            (BROWSER_BRIDGE_TOKEN_ENV.to_string(), self.token.clone()),
        ]
    }
}

impl AppState {
    pub fn set_browser_bridge(&self, config: BrowserBridgeConfig) -> Result<(), String> {
        let mut bridge = self
            .browser_bridge
            .write()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())?;
        *bridge = Some(config);
        Ok(())
    }

    pub fn browser_bridge_config(&self) -> Result<Option<BrowserBridgeConfig>, String> {
        self.browser_bridge
            .read()
            .map_err(|_| "Browser bridge config lock is poisoned".to_string())
            .map(|bridge| bridge.clone())
    }
}
