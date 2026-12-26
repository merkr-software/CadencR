//! Which addresses a peer may advertise and this machine may call.
//!
//! A peer's URL arrives from the peer itself, from a relay, or from a pairing
//! code, and a node token and request bodies go to it: it must be a plain
//! `https://host[:port]` origin, and never point at this host's loopback, an
//! unspecified, link-local (cloud metadata), multicast or broadcast address.
//! The same rule filters what a DNS name resolves to at call time, so a name
//! cannot stand in for a refused address.
//!
//! Local policy: loopback peers are refused unless the machine was built
//! with [`AddressPolicy::LOOPBACK_ALLOWED`] (several machines in one process:
//! tests; never set by the service startup). Machines on one host reach each
//! other over its LAN addresses, which are allowed.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// What this machine accepts as a peer address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AddressPolicy {
    pub allow_loopback: bool,
}

impl AddressPolicy {
    pub const STRICT: Self = Self {
        allow_loopback: false,
    };
    pub const LOOPBACK_ALLOWED: Self = Self {
        allow_loopback: true,
    };

    /// `url` as the origin to store and call (`https://host[:port]`, host
    /// lowercased, default port dropped), or why it is refused.
    pub fn peer_origin(self, url: &str) -> Result<String, String> {
        let parsed = reqwest::Url::parse(url).map_err(|error| format!("{url}: {error}"))?;
        if parsed.scheme() != "https" {
            return Err(format!("{url}: only https:// is accepted"));
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(format!("{url}: credentials in a URL are refused"));
        }
        if !matches!(parsed.path(), "" | "/")
            || parsed.query().is_some()
            || parsed.fragment().is_some()
        {
            return Err(format!("{url}: an address is an origin, without a path"));
        }
        let host = parsed.host_str().unwrap_or_default();
        let literal = host.trim_start_matches('[').trim_end_matches(']');
        match literal.parse::<IpAddr>() {
            Ok(ip) => self.check_ip(ip),
            Err(_) if host.is_empty() => Err("no host".into()),
            Err(_) => self.check_name(host),
        }
        .map_err(|why| format!("{url}: {why}"))?;
        Ok(parsed.origin().ascii_serialization())
    }

    /// The callable origins among `urls`, in order and without duplicates,
    /// and why each other one was refused.
    pub fn sort_urls<'a>(self, urls: impl IntoIterator<Item = &'a String>) -> SortedUrls {
        let mut sorted = SortedUrls::default();
        for url in urls {
            match self.peer_origin(url) {
                Ok(origin) if !sorted.callable.contains(&origin) => sorted.callable.push(origin),
                Ok(_) => {}
                Err(why) => sorted.refused.push(why),
            }
        }
        sorted
    }

    /// Whether a resolved or literal address may be called.
    pub fn allows_ip(self, ip: IpAddr) -> bool {
        self.check_ip(ip).is_ok()
    }

    fn check_name(self, name: &str) -> Result<(), String> {
        let name = name.trim_end_matches('.').to_ascii_lowercase();
        if (name == "localhost" || name.ends_with(".localhost")) && !self.allow_loopback {
            return Err("a loopback name is refused".into());
        }
        Ok(())
    }

    fn check_ip(self, ip: IpAddr) -> Result<(), String> {
        let ip = match ip {
            IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
            IpAddr::V4(_) => ip,
        };
        if ip.is_loopback() {
            return if self.allow_loopback {
                Ok(())
            } else {
                Err("a loopback address is refused".into())
            };
        }
        let refused = match ip {
            IpAddr::V4(v4) => refused_v4(v4),
            IpAddr::V6(v6) => refused_v6(v6),
        };
        if refused {
            Err(format!("{ip} is not a machine address"))
        } else {
            Ok(())
        }
    }
}

fn refused_v4(ip: Ipv4Addr) -> bool {
    ip.is_unspecified()
        || ip.octets()[0] == 0
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
}

fn refused_v6(ip: Ipv6Addr) -> bool {
    ip.is_unspecified() || ip.is_multicast() || ip.is_unicast_link_local()
}

/// Resolves a peer's DNS name and keeps only addresses the policy allows,
/// so a name never reaches a refused address.
pub(super) struct PolicyResolver(pub AddressPolicy);

impl reqwest::dns::Resolve for PolicyResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let policy = self.0;
        Box::pin(async move {
            let host = name.as_str().to_string();
            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .filter(|address| policy.allows_ip(address.ip()))
                .collect();
            if resolved.is_empty() {
                return Err(format!("{host} resolves to no address a peer may have").into());
            }
            let addresses: reqwest::dns::Addrs = Box::new(resolved.into_iter());
            Ok(addresses)
        })
    }
}

/// [`AddressPolicy::sort_urls`].
#[derive(Debug, Default, PartialEq)]
pub struct SortedUrls {
    pub callable: Vec<String>,
    pub refused: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refused_addresses_are_set_apart_from_callable_ones() {
        let urls: Vec<String> = [
            "https://169.254.10.2:5006",
            "https://192.168.1.20:5006",
            "https://192.168.1.20:5006/",
            "https://box.ts.net",
        ]
        .map(String::from)
        .to_vec();
        let sorted = AddressPolicy::STRICT.sort_urls(&urls);
        assert_eq!(
            sorted.callable,
            ["https://192.168.1.20:5006", "https://box.ts.net"]
        );
        assert_eq!(sorted.refused.len(), 1);
        assert!(sorted.refused[0].starts_with("https://169.254.10.2:5006"));
    }

    #[test]
    fn peers_advertise_https_origins_on_machine_addresses() {
        let strict = AddressPolicy::STRICT;
        for (url, origin) in [
            ("https://192.168.1.20:5006", "https://192.168.1.20:5006"),
            ("https://192.168.1.20:5006/", "https://192.168.1.20:5006"),
            ("https://Studio.TS.net", "https://studio.ts.net"),
            ("https://studio.ts.net:443", "https://studio.ts.net"),
            (
                "https://100.101.102.103:5006",
                "https://100.101.102.103:5006",
            ),
            ("https://[fd00::1]:5006", "https://[fd00::1]:5006"),
        ] {
            assert_eq!(strict.peer_origin(url).as_deref(), Ok(origin), "{url}");
        }
        for url in [
            "http://192.168.1.20:5006",
            "ftp://192.168.1.20",
            "https://u:p@192.168.1.20",
            "https://192.168.1.20:5006/api",
            "https://192.168.1.20:5006/?x=1",
            "https://127.0.0.1:5006",
            "https://127.8.0.1:5006",
            "https://[::1]:5006",
            "https://[::ffff:127.0.0.1]:5006",
            "https://localhost:5006",
            "https://box.localhost",
            "https://0.0.0.0:5006",
            "https://[::]:5006",
            "https://169.254.169.254",
            "https://[fe80::1]:5006",
            "https://224.0.0.1",
            "https://255.255.255.255",
            "not a url",
        ] {
            assert!(strict.peer_origin(url).is_err(), "{url}");
        }
    }

    #[test]
    fn loopback_is_allowed_only_by_the_local_policy() {
        let local = AddressPolicy::LOOPBACK_ALLOWED;
        assert_eq!(
            local.peer_origin("https://127.0.0.1:5006").as_deref(),
            Ok("https://127.0.0.1:5006")
        );
        assert!(local.peer_origin("https://localhost:5006").is_ok());
        assert!(local.peer_origin("http://127.0.0.1:5006").is_err());
        assert!(local.peer_origin("https://169.254.169.254").is_err());
        assert!(!AddressPolicy::STRICT.allows_ip("127.0.0.1".parse().unwrap()));
        assert!(local.allows_ip("127.0.0.1".parse().unwrap()));
    }

    #[tokio::test]
    async fn a_name_never_resolves_to_a_refused_address() {
        use reqwest::dns::Resolve;
        use std::str::FromStr;
        let name = || reqwest::dns::Name::from_str("localhost").unwrap();
        assert!(PolicyResolver(AddressPolicy::STRICT)
            .resolve(name())
            .await
            .is_err());
        let local: Vec<SocketAddr> = PolicyResolver(AddressPolicy::LOOPBACK_ALLOWED)
            .resolve(name())
            .await
            .unwrap()
            .collect();
        assert!(local.iter().all(|address| address.ip().is_loopback()));
        assert!(!local.is_empty());
    }
}
