//! What a pull request changes, file by file, and the text around it.

use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use serde_json::json;
use utoipa::ToSchema;

use crate::forge::github::github_get;
use crate::forge::github_query::{ask, full_name, graphql_number, refusal, repository_variables};
use crate::forge::issues::IssuesError;
use crate::forge::provider::ForgeContext;

const PER_PAGE: usize = 100;
/// GitHub gives 3,000 files at most.
const LAST_PAGE: u32 = 30;
const MAX_PATH_CHARS: usize = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
#[schema(as = PluginPullFileStatus)]
pub enum FileStatus {
    Added,
    Removed,
    Modified,
    Renamed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullFile)]
pub struct PullFile {
    pub path: String,
    /// Where it was before a rename.
    pub previous_path: Option<String>,
    pub status: FileStatus,
    pub additions: u32,
    pub deletions: u32,
    /// Its unified hunks. `None` for a binary file, a plain rename, or one
    /// too large for GitHub to show.
    pub patch: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullFiles)]
pub struct PullFiles {
    pub files: Vec<PullFile>,
    /// `None` at the end.
    pub next_page: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ToSchema)]
#[schema(as = PluginPullFileText)]
pub struct PullFileText {
    /// `None` for a binary file or one GitHub does not give whole.
    pub text: Option<String>,
}

/// The commits between which a second look is taken.
#[derive(Clone, Copy)]
pub struct Since<'a> {
    pub base: &'a str,
    pub head: &'a str,
}

#[derive(Deserialize)]
struct RestFile {
    filename: String,
    previous_filename: Option<String>,
    status: String,
    additions: u32,
    deletions: u32,
    patch: Option<String>,
}

#[derive(Deserialize)]
struct RestPull {
    head: RestCommit,
}

#[derive(Deserialize)]
struct RestCommit {
    sha: String,
}

#[derive(Deserialize)]
struct Comparison {
    #[serde(default)]
    files: Vec<RestFile>,
}

impl From<RestFile> for PullFile {
    fn from(file: RestFile) -> Self {
        Self {
            path: file.filename,
            previous_path: file.previous_filename,
            status: match file.status.as_str() {
                "added" | "copied" => FileStatus::Added,
                "removed" => FileStatus::Removed,
                "renamed" => FileStatus::Renamed,
                _ => FileStatus::Modified,
            },
            additions: file.additions,
            deletions: file.deletions,
            patch: file.patch,
        }
    }
}

pub(super) async fn files(
    ctx: &ForgeContext,
    number: u64,
    page: u32,
    head: Option<&str>,
) -> Result<PullFiles, IssuesError> {
    let head = head.map(commit).transpose()?;
    let number = graphql_number(number)?;
    let page = page.clamp(1, LAST_PAGE);
    let url = format!(
        "{}/repos/{}/pulls/{number}/files?per_page={PER_PAGE}&page={page}",
        ctx.api_base_url,
        full_name(ctx)
    );
    let found: Vec<RestFile> = ctx.http.request_json(github_get(ctx, &url)).await?;
    // GitHub lists the files of the latest commit, without saying which it is.
    // Asked after them: a push while they were read shows too.
    if let Some(head) = head {
        if !head_now(ctx, number).await?.eq_ignore_ascii_case(&head) {
            return Err(IssuesError::HeadChanged);
        }
    }
    Ok(PullFiles {
        next_page: (found.len() == PER_PAGE && page < LAST_PAGE).then_some(page + 1),
        files: found.into_iter().map(PullFile::from).collect(),
    })
}

async fn head_now(ctx: &ForgeContext, number: i32) -> Result<String, IssuesError> {
    let url = format!(
        "{}/repos/{}/pulls/{number}",
        ctx.api_base_url,
        full_name(ctx)
    );
    let now: RestPull = ctx.http.request_json(github_get(ctx, &url)).await?;
    Ok(now.head.sha)
}

/// GitHub compares 300 files at most, in one page.
pub(super) async fn compared(
    ctx: &ForgeContext,
    since: Since<'_>,
) -> Result<PullFiles, IssuesError> {
    let url = format!(
        "{}/repos/{}/compare/{}...{}",
        ctx.api_base_url,
        full_name(ctx),
        commit(since.base)?,
        commit(since.head)?
    );
    let found: Comparison = ctx.http.request_json(github_get(ctx, &url)).await?;
    Ok(PullFiles {
        files: found.files.into_iter().map(PullFile::from).collect(),
        next_page: None,
    })
}

const TEXT_QUERY: &str = "
query($owner: String!, $name: String!, $file: String!) {
  repository(owner: $owner, name: $name) {
    object(expression: $file) { ... on Blob { text isBinary isTruncated } }
  }
}";

#[derive(Deserialize)]
struct Data {
    repository: Option<Repository>,
}

#[derive(Deserialize)]
struct Repository {
    object: Option<Blob>,
}

/// Empty for what is not a file.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blob {
    text: Option<String>,
    is_binary: Option<bool>,
    is_truncated: Option<bool>,
}

pub(super) async fn text(
    ctx: &ForgeContext,
    path: &str,
    sha: &str,
) -> Result<PullFileText, IssuesError> {
    if path.is_empty() || path.len() > MAX_PATH_CHARS || path.contains('\0') {
        return Err(IssuesError::Invalid("`path` is not a file's".into()));
    }
    let mut variables = repository_variables(ctx);
    variables["file"] = json!(format!("{}:{path}", commit(sha)?));
    let answer = ask::<Data>(ctx, TEXT_QUERY, &variables).await?;
    let Some(blob) = answer.data.and_then(|data| data.repository?.object) else {
        return Err(refusal(answer.errors));
    };
    let whole = blob.is_binary != Some(true) && blob.is_truncated == Some(false);
    Ok(PullFileText {
        text: blob.text.filter(|_| whole),
    })
}

/// A commit's full name, which is all an address or an expression takes here.
pub(super) fn commit(sha: &str) -> Result<String, IssuesError> {
    let valid = matches!(sha.len(), 40 | 64) && sha.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        return Err(IssuesError::Invalid(
            "a commit is named by its full SHA".into(),
        ));
    }
    Ok(utf8_percent_encode(sha, NON_ALPHANUMERIC).to_string())
}

#[cfg(test)]
mod tests {
    use serde_json::Value;

    use super::*;
    use crate::forge::github_query::test_support::github;

    fn file(name: &str, status: &str) -> Value {
        json!({"filename": name, "status": status, "additions": 1, "deletions": 0, "patch": "@@ -0,0 +1 @@\n+a"})
    }

    #[tokio::test]
    async fn pages_until_a_short_one() {
        let full: Vec<Value> = (0..PER_PAGE)
            .map(|at| file(&format!("f{at}"), "modified"))
            .collect();
        let fake = github(vec![
            ("page=1 ", json!(full)),
            ("page=2 ", json!([file("last", "added"), {
                "filename": "b", "previous_filename": "a", "status": "renamed", "additions": 0, "deletions": 0
            }])),
        ])
        .await;
        let first = files(&fake.ctx, 7, 0, None).await.unwrap();
        assert_eq!((first.files.len(), first.next_page), (PER_PAGE, Some(2)));
        let last = files(&fake.ctx, 7, 2, None).await.unwrap();
        assert_eq!(last.next_page, None);
        assert_eq!(last.files[0].status, FileStatus::Added);
        assert_eq!(last.files[1].previous_path.as_deref(), Some("a"));
        assert_eq!(last.files[1].patch, None);
    }

    #[tokio::test]
    async fn files_are_those_of_the_commit_the_page_shows() {
        let (shown, pushed) = ("a".repeat(40), "b".repeat(40));
        let fake = github(vec![
            ("/pulls/7/files", json!([file("a.rs", "modified")])),
            ("/pulls/7 ", json!({"head": {"sha": shown}})),
        ])
        .await;
        let read = files(&fake.ctx, 7, 1, Some(&shown)).await.unwrap();
        assert_eq!(read.files.len(), 1);
        let moved = files(&fake.ctx, 7, 1, Some(&pushed)).await;
        assert!(matches!(moved, Err(IssuesError::HeadChanged)));
        let unnamed = files(&fake.ctx, 7, 1, Some("main")).await;
        assert!(matches!(unnamed, Err(IssuesError::Invalid(_))));
    }

    #[tokio::test]
    async fn a_second_look_compares_two_commits() {
        let (base, head) = ("a".repeat(40), "b".repeat(40));
        let fake = github(vec![(
            "/compare/",
            json!({"files": [file("a.rs", "modified")]}),
        )])
        .await;
        let since = Since {
            base: &base,
            head: &head,
        };
        let read = compared(&fake.ctx, since).await.unwrap();
        assert_eq!(read.files.len(), 1);
        assert_eq!(
            fake.sent(&format!("/compare/{base}...{head}")).len(),
            1,
            "the two commits asked"
        );
        for wrong in ["main", "../../other", "", "abc", &"g".repeat(40)] {
            let since = Since {
                base: wrong,
                head: &head,
            };
            let refused = compared(&fake.ctx, since).await;
            assert!(matches!(refused, Err(IssuesError::Invalid(_))), "{wrong}");
        }
    }

    #[tokio::test]
    async fn a_files_text_is_given_whole_or_not_at_all() {
        let answer = |blob: Value| json!({"data": {"repository": {"object": blob}}});
        let sha = "a".repeat(40);
        for (blob, expected) in [
            (
                json!({"text": "one\ntwo", "isBinary": false, "isTruncated": false}),
                Some("one\ntwo"),
            ),
            (
                json!({"text": "one", "isBinary": false, "isTruncated": true}),
                None,
            ),
            (
                json!({"text": null, "isBinary": true, "isTruncated": false}),
                None,
            ),
            (json!({}), None),
        ] {
            let fake = github(vec![("object(expression", answer(blob))]).await;
            let read = text(&fake.ctx, "src/a.rs", &sha).await.unwrap();
            assert_eq!(read.text.as_deref(), expected);
            assert_eq!(
                fake.sent("object(expression")[0]["variables"]["file"],
                format!("{sha}:src/a.rs")
            );
        }
        let fake = github(vec![("object(expression", answer(Value::Null))]).await;
        let missing = text(&fake.ctx, "gone", &sha).await;
        assert!(matches!(missing, Err(IssuesError::NotFound)));
        let unnamed = text(&fake.ctx, "a", "HEAD").await;
        assert!(matches!(unnamed, Err(IssuesError::Invalid(_))));
    }
}
