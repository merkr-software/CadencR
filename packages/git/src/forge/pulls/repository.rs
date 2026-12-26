//! Which repository a project's pull requests are in, under its current name.
//!
//! REST answers a renamed repository with a redirect that is never followed,
//! and a search finds nothing under an old name, so the name is asked for once
//! and kept a while: every read of a page needs it.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::forge::github::split_full_name;
use crate::forge::github_query::{ask, full_name, refusal, repository_variables, Named};
use crate::forge::issues::IssuesError;
use crate::forge::provider::ForgeContext;

const KEPT_FOR: Duration = Duration::from_secs(600);
const MAX_KEPT: usize = 256;

const QUERY: &str = "
query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { nameWithOwner parent { nameWithOwner } }
}";

#[derive(Clone)]
struct Names {
    own: String,
    target: String,
}

/// Keyed by the API and the name the remote has.
static KEPT: LazyLock<Mutex<HashMap<String, (Instant, Names)>>> = LazyLock::new(Mutex::default);

/// The project's repository and the one holding its pull requests: the same,
/// except for a fork.
pub(super) struct Resolved {
    pub own: ForgeContext,
    pub target: ForgeContext,
}

#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
struct Repository {
    #[serde(flatten)]
    own: Named,
    parent: Option<Named>,
}

pub(super) async fn resolve(ctx: &ForgeContext) -> Result<Resolved, IssuesError> {
    let key = format!("{}#{}", ctx.api_base_url, full_name(ctx));
    let names = match kept(&key) {
        Some(names) => names,
        None => {
            let names = read(ctx).await?;
            keep(key, names.clone());
            names
        }
    };
    Ok(Resolved {
        own: named(ctx, &names.own)?,
        target: named(ctx, &names.target)?,
    })
}

async fn read(ctx: &ForgeContext) -> Result<Names, IssuesError> {
    let answer = ask::<Data>(ctx, QUERY, &repository_variables(ctx)).await?;
    let Some(found) = answer.data.and_then(|data| data.repository) else {
        return Err(refusal(answer.errors));
    };
    let own = found.own.name_with_owner;
    let target = found.parent.map(|parent| parent.name_with_owner);
    Ok(Names {
        target: target.unwrap_or_else(|| own.clone()),
        own,
    })
}

fn named(ctx: &ForgeContext, name: &str) -> Result<ForgeContext, IssuesError> {
    let (owner, repo) = split_full_name(name)?;
    let mut ctx = ctx.clone();
    ctx.remote.owner = owner.into();
    ctx.remote.repo = repo.into();
    // The page of the repository, from the old one's: images may be relative.
    if let Some(site) = ctx.remote.web_base.rsplitn(3, '/').nth(2) {
        ctx.remote.web_base = format!("{site}/{name}");
    }
    Ok(ctx)
}

fn kept(key: &str) -> Option<Names> {
    let kept = KEPT.lock().unwrap_or_else(|lock| lock.into_inner());
    kept.get(key)
        .filter(|(read_at, _)| read_at.elapsed() < KEPT_FOR)
        .map(|(_, names)| names.clone())
}

fn keep(key: String, names: Names) {
    let mut kept = KEPT.lock().unwrap_or_else(|lock| lock.into_inner());
    if kept.len() >= MAX_KEPT {
        kept.retain(|_, (read_at, _)| read_at.elapsed() < KEPT_FOR);
        if kept.len() >= MAX_KEPT {
            kept.clear();
        }
    }
    kept.insert(key, (Instant::now(), names));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::forge::github_query::test_support::github;

    #[tokio::test]
    async fn a_fork_names_its_parent_and_is_asked_once() {
        let fake = github(vec![(
            "parent",
            json!({"data": {"repository": {
                "nameWithOwner": "acme/renamed", "parent": {"nameWithOwner": "upstream/repo"}
            }}}),
        )])
        .await;
        for _ in 0..2 {
            let resolved = resolve(&fake.ctx).await.unwrap();
            assert_eq!(full_name(&resolved.own), "acme/renamed");
            assert_eq!(full_name(&resolved.target), "upstream/repo");
        }
        assert_eq!(fake.sent("parent").len(), 1);
    }

    #[test]
    fn the_web_address_follows_the_name() {
        let mut ctx = crate::forge::test_support::context(
            "https://api.github.com".into(),
            crate::host::GitHost::GitHub,
        );
        ctx.remote.web_base = "https://github.com/acme/repo".into();
        let renamed = named(&ctx, "upstream/app").unwrap();
        assert_eq!(renamed.remote.web_base, "https://github.com/upstream/app");
    }
}
