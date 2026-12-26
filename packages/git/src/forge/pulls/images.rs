//! The images of a pull request's texts, under the rules of an issue's, and
//! the avatars of the people in both.

use reqwest::Url;

use super::{detail, discussion};
use crate::forge::image_routes::{fetch_avatar, fetch_content_image};
use crate::forge::issues::{written_in, IssuesError};
use crate::forge::provider::ForgeContext;
use crate::host::GitHost;

const AVATAR_HOST: &str = "avatars.githubusercontent.com";
/// Twice what is shown, for dense screens.
const AVATAR_PIXELS: u32 = 80;

pub(super) async fn image(
    ctx: &ForgeContext,
    number: u64,
    source: &str,
) -> Result<(Vec<u8>, String), IssuesError> {
    let (detail, said) = tokio::try_join!(
        detail::detail(ctx, number),
        discussion::discussion(ctx, number)
    )?;
    let texts = std::iter::once(&detail.body_markdown)
        .chain(said.comments.iter().map(|comment| &comment.body_markdown))
        .chain(said.reviews.iter().map(|review| &review.body_markdown))
        .chain(
            said.threads
                .iter()
                .flat_map(|thread| &thread.comments)
                .map(|comment| &comment.body_markdown),
        );
    let written = texts
        .into_iter()
        .find_map(|text| written_in(text, source))
        .ok_or(IssuesError::ImageNotFound)?;
    fetch_content_image(ctx, GitHost::GitHub, Some(&detail.pull.head_sha), &written)
        .await
        .map_err(IssuesError::Host)
}

/// The picture of a GitHub account. A page gives the address it read; only its
/// account number is kept, so the request says nothing else.
pub async fn avatar(source: &str) -> Result<(Vec<u8>, String), IssuesError> {
    let address = avatar_address(source)
        .ok_or_else(|| IssuesError::Invalid("not the address of a GitHub avatar".into()))?;
    fetch_avatar(address).await.map_err(IssuesError::Host)
}

/// `https://avatars.githubusercontent.com/u/<id>` for a person, `/in/<id>` for
/// an app, `/t/<id>` for a team.
fn avatar_address(source: &str) -> Option<Url> {
    let url = Url::parse(source).ok()?;
    if url.scheme() != "https" || url.host_str() != Some(AVATAR_HOST) || url.port().is_some() {
        return None;
    }
    let mut segments = url.path_segments()?;
    let (kind, id) = (segments.next()?, segments.next()?);
    let known = matches!(kind, "u" | "in" | "t")
        && segments.next().is_none()
        && (1..=12).contains(&id.len())
        && id.bytes().all(|byte| byte.is_ascii_digit());
    known
        .then(|| {
            Url::parse(&format!(
                "https://{AVATAR_HOST}/{kind}/{id}?s={AVATAR_PIXELS}"
            ))
            .ok()
        })
        .flatten()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::discussion::test_support::discussion_answer;
    use super::super::node::test_support::pull_node;
    use super::*;
    use crate::forge::github_query::test_support::github;

    #[test]
    fn an_avatar_is_an_account_number_and_nothing_else() {
        let address = |source: &str| avatar_address(source).map(String::from);
        assert_eq!(
            address("https://avatars.githubusercontent.com/u/583231?u=abc&v=4").as_deref(),
            Some("https://avatars.githubusercontent.com/u/583231?s=80")
        );
        assert!(address("https://avatars.githubusercontent.com/in/15368?v=4").is_some());
        for refused in [
            "http://avatars.githubusercontent.com/u/1",
            "https://avatars.githubusercontent.com.evil.test/u/1",
            "https://evil.test/u/1",
            "https://avatars.githubusercontent.com/u/secret",
            "https://avatars.githubusercontent.com/u/1/leak",
            "https://avatars.githubusercontent.com:8443/u/1",
            "",
        ] {
            assert_eq!(address(refused), None, "{refused}");
        }
    }

    #[tokio::test]
    async fn only_an_address_written_on_the_pull_request_is_fetched() {
        let node = pull_node(
            7,
            json!({
                "body": "![a](https://a.test/a.png)", "baseRefOid": "c", "viewerCanUpdate": false,
                "history": {"totalCount": 0, "nodes": []}, "runs": {"nodes": []}
            }),
        );
        let fake = github(vec![
            (
                "history:",
                json!({"data": {"repository": {"pullRequest": node}}}),
            ),
            (
                "reviewThreads",
                discussion_answer("![b](http://b.test/b.png)"),
            ),
        ])
        .await;
        let refused = image(&fake.ctx, 7, "https://evil.test/c.png").await;
        assert!(matches!(refused, Err(IssuesError::ImageNotFound)));
        // Found in a comment, then refused by the download: it is not `https:`.
        let found = image(&fake.ctx, 7, "http://b.test/b.png").await;
        assert!(matches!(found, Err(IssuesError::Host(_))));
    }
}
