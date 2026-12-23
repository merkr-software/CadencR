//! Public hosts a development build answers from this machine.
//!
//! `CADENCR_DEV_HOSTS="127.0.0.1:<port> github.com api.example.com"` sends the
//! named hosts to a local TLS server whose certificate authority is the PEM
//! file `CADENCR_DEV_HOSTS_CA`. URLs, origin checks and signatures are those of
//! production, so a plugin is installed and used end to end without a real
//! account or a published release. Release builds contain none of this.

#[cfg(debug_assertions)]
pub use development::{answers, apply};
#[cfg(not(debug_assertions))]
pub use release::{answers, apply};

#[cfg(not(debug_assertions))]
mod release {
    pub fn answers(_host: &str) -> bool {
        false
    }

    pub fn apply(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        builder
    }
}

#[cfg(debug_assertions)]
mod development {
    use std::net::SocketAddr;
    use std::sync::LazyLock;

    static HOSTS: LazyLock<Option<DevHosts>> = LazyLock::new(|| {
        let hosts = std::env::var("CADENCR_DEV_HOSTS").ok()?;
        let authority = std::env::var("CADENCR_DEV_HOSTS_CA").unwrap_or_default();
        // A typo must not send a simulated account's requests to the real host.
        Some(DevHosts::read(&hosts, &authority).unwrap_or_else(|error| {
            panic!("CADENCR_DEV_HOSTS / CADENCR_DEV_HOSTS_CA: {error}");
        }))
    });

    struct DevHosts {
        address: SocketAddr,
        hosts: Vec<String>,
        authority: reqwest::Certificate,
    }

    impl DevHosts {
        fn read(hosts: &str, authority: &str) -> Result<Self, String> {
            let (address, hosts) = parse(hosts)?;
            let pem = std::fs::read(authority).map_err(|error| format!("{authority}: {error}"))?;
            let authority =
                reqwest::Certificate::from_pem(&pem).map_err(|error| error.to_string())?;
            Ok(Self {
                address,
                hosts,
                authority,
            })
        }
    }

    fn parse(value: &str) -> Result<(SocketAddr, Vec<String>), String> {
        let mut words = value.split_whitespace();
        let address = words
            .next()
            .and_then(|word| word.parse::<SocketAddr>().ok())
            .filter(|address| address.ip().is_loopback())
            .ok_or("expected a loopback address and port first")?;
        Ok((address, words.map(str::to_owned).collect()))
    }

    /// Whether requests to `host` stay on this machine.
    pub fn answers(host: &str) -> bool {
        HOSTS
            .as_ref()
            .is_some_and(|dev| dev.hosts.iter().any(|known| known == host))
    }

    pub fn apply(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        let Some(dev) = HOSTS.as_ref() else {
            return builder;
        };
        dev.hosts.iter().fold(
            builder.add_root_certificate(dev.authority.clone()),
            |builder, host| builder.resolve(host, dev.address),
        )
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn only_a_loopback_address_can_answer() {
            let (address, hosts) = parse("127.0.0.1:9443 github.com api.example.com").unwrap();
            assert_eq!(address.port(), 9443);
            assert_eq!(hosts, ["github.com", "api.example.com"]);
            for refused in ["", "github.com", "10.0.0.1:9443 github.com", "127.0.0.1 a"] {
                assert!(parse(refused).is_err(), "{refused}");
            }
        }

        #[test]
        fn nothing_is_redirected_by_default() {
            assert!(!answers("github.com"));
        }
    }
}
