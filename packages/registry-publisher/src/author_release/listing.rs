use super::models::{Asset, Release};
use super::state::conflict;
use super::transport::Transport;
use crate::author_release::Error as AppError;

const MAX_PAGES: u8 = 10;
const PAGE_SIZE: usize = 100;

pub(super) async fn find_release(
    transport: &Transport,
    token: &str,
    repository: &str,
    tag: &str,
) -> Result<Option<Release>, AppError> {
    let mut found: Option<Release> = None;
    for page in 1..=MAX_PAGES {
        let releases: Vec<Release> = transport
            .get_json(
                token,
                &format!("/repos/{repository}/releases?per_page={PAGE_SIZE}&page={page}"),
            )
            .await?;
        for release in &releases {
            if release.tag_name == tag {
                match &found {
                    Some(existing) if existing.id == release.id => continue,
                    Some(_) => {
                        return Err(conflict("GitHub contains duplicate releases for this tag"));
                    }
                    None => found = Some(release.clone()),
                }
            }
        }
        if releases.len() < PAGE_SIZE {
            return Ok(found);
        }
    }
    Err(conflict("GitHub release listing exceeded 1000 entries"))
}

pub(super) async fn list_assets(
    transport: &Transport,
    token: &str,
    repository: &str,
    release_id: u64,
) -> Result<Vec<Asset>, AppError> {
    let mut all = Vec::new();
    for page in 1..=MAX_PAGES {
        let page_assets: Vec<Asset> = transport
            .get_json(
                token,
                &format!(
                    "/repos/{repository}/releases/{release_id}/assets?per_page={PAGE_SIZE}&page={page}"
                ),
            )
            .await?;
        let done = page_assets.len() < PAGE_SIZE;
        all.extend(page_assets);
        if done {
            return Ok(all);
        }
    }
    Err(conflict("GitHub asset listing exceeded 1000 entries"))
}

pub(super) async fn get_release(
    transport: &Transport,
    token: &str,
    repository: &str,
    release_id: u64,
) -> Result<Release, AppError> {
    transport
        .get_json(token, &format!("/repos/{repository}/releases/{release_id}"))
        .await
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use axum::extract::Query;
    use axum::routing::get;
    use axum::Router;
    use serde_json::{json, Value};

    use super::*;

    fn release_item(id: u64, tag: &str) -> Value {
        json!({
            "id": id,
            "tag_name": tag,
            "target_commitish": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "name": tag,
            "body": "notes",
            "draft": true,
            "prerelease": false,
        })
    }

    async fn fixture_transport(app: Router) -> Transport {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        Transport::fixture(client, format!("http://{address}"))
    }

    #[tokio::test]
    async fn deduplicates_same_release_id_shifted_across_page_boundary() {
        let tag = "plugins/theme-graphite/v0.1.0";
        let app = Router::new().route(
            "/repos/acme/provider/releases",
            get(move |Query(params): Query<HashMap<String, String>>| {
                let page = params.get("page").map(String::as_str).unwrap_or("1");
                let body = if page == "1" {
                    let mut items: Vec<Value> = (1..PAGE_SIZE as u64)
                        .map(|id| release_item(1000 + id, &format!("v0.0.{id}")))
                        .collect();
                    items.push(release_item(7, tag));
                    Value::Array(items).to_string()
                } else {
                    // Concurrent insertion on page 1 shifted release 7 onto page 2.
                    Value::Array(vec![release_item(7, tag), release_item(2000, "v0.0.0")])
                        .to_string()
                };
                async move { body }
            }),
        );
        let transport = fixture_transport(app).await;
        let found = find_release(&transport, "secret", "acme/provider", tag)
            .await
            .unwrap()
            .expect("matching release should be found");
        assert_eq!(found.id, 7);
        assert_eq!(found.tag_name, tag);
    }

    #[tokio::test]
    async fn rejects_distinct_release_ids_with_the_same_tag_across_pages() {
        let tag = "plugins/theme-graphite/v0.1.0";
        let app = Router::new().route(
            "/repos/acme/provider/releases",
            get(move |Query(params): Query<HashMap<String, String>>| {
                let page = params.get("page").map(String::as_str).unwrap_or("1");
                let body = if page == "1" {
                    let mut items: Vec<Value> = (1..PAGE_SIZE as u64)
                        .map(|id| release_item(1000 + id, &format!("v0.0.{id}")))
                        .collect();
                    items.push(release_item(7, tag));
                    Value::Array(items).to_string()
                } else {
                    Value::Array(vec![release_item(8, tag)]).to_string()
                };
                async move { body }
            }),
        );
        let transport = fixture_transport(app).await;
        let Err(error) = find_release(&transport, "secret", "acme/provider", tag).await else {
            panic!("expected duplicate tag conflict");
        };
        assert!(matches!(
            error,
            AppError::Coded {
                code: "PUBLICATION_RELEASE_CONFLICT",
                ..
            }
        ));
    }
}
