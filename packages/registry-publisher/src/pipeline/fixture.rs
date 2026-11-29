//! In-memory remote transport; real publication/signing/state primitives remain in use.
use serde_json::json;
use sha2::{Digest as _, Sha256};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;

use super::*;
use crate::github::discovery::{DiscoveryHead, SetDiscoveryRequest};
use crate::github::{Asset, CreateDraftRequest, Release, UploadAssetRequest, VerifyAssetRequest};
use crate::{DownloadRequest, Downloaded};

pub(super) use crate::test_support::{PRIVATE, PUBLIC};
pub(super) const REPOSITORY: &str = "cadencr/registry";
pub(super) const COMMIT: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[derive(Default)]
pub(super) struct Client {
    pub(super) tags: RefCell<HashMap<String, String>>,
    pub(super) releases: RefCell<HashMap<String, Release>>,
    assets: RefCell<HashMap<u64, Vec<Asset>>>,
    pub(super) bytes: RefCell<HashMap<String, Vec<u8>>>,
    pub(super) branch: RefCell<String>,
    head: RefCell<Option<DiscoveryHead>>,
    pub(super) writes: Cell<u64>,
    pub(super) requests: RefCell<Vec<String>>,
    pub(super) lose_responses: Cell<bool>,
    pub(super) fail_public: Cell<bool>,
    pub(super) dead_sources: Cell<bool>,
}
impl Client {
    fn write(&self) {
        self.writes.set(self.writes.get() + 1);
    }
    fn result<T>(&self, value: T) -> Result<T, PublisherError> {
        if self.lose_responses.get() {
            Err(PublisherError::new("lost fixture response"))
        } else {
            Ok(value)
        }
    }
    fn raw_url(&self) -> String {
        let branch = self.branch.borrow();
        cadencr_registry_core::discovery_url(
            REPOSITORY,
            if branch.is_empty() { "main" } else { &branch },
        )
        .unwrap()
    }
}
impl PipelineClient for Client {
    fn ensure_tag(&self, tag: &str, commit: &str) -> Result<(), PublisherError> {
        let mut tags = self.tags.borrow_mut();
        if let Some(existing) = tags.get(tag) {
            if existing != commit {
                return Err(PublisherError::new("fixture tag conflicts"));
            }
        } else {
            self.write();
            tags.insert(tag.into(), commit.into());
        }
        Ok(())
    }
}
impl ReleaseClient for Client {
    fn get_tag_commit(&self, tag: &str) -> Result<Option<String>, PublisherError> {
        Ok(self.tags.borrow().get(tag).cloned())
    }
    fn find_release(&self, tag: &str) -> Result<Option<Release>, PublisherError> {
        Ok(self.releases.borrow().get(tag).cloned())
    }
    fn get_release(&self, id: u64) -> Result<Option<Release>, PublisherError> {
        Ok(self
            .releases
            .borrow()
            .values()
            .find(|release| release.id == id)
            .cloned())
    }
    fn create_draft(&self, request: CreateDraftRequest<'_>) -> Result<Release, PublisherError> {
        self.write();
        let release = Release {
            id: self.releases.borrow().len() as u64 + 1,
            draft: true,
            prerelease: false,
            tag_name: request.tag.into(),
            target_commitish: request.commit.into(),
            body: request.body.into(),
        };
        self.releases
            .borrow_mut()
            .insert(request.tag.into(), release.clone());
        self.result(release)
    }
    fn list_assets(&self, id: u64) -> Result<Vec<Asset>, PublisherError> {
        Ok(self.assets.borrow().get(&id).cloned().unwrap_or_default())
    }
    fn upload_asset(&self, request: UploadAssetRequest<'_>) -> Result<Asset, PublisherError> {
        self.write();
        let release = self
            .releases
            .borrow()
            .values()
            .find(|r| r.id == request.release_id)
            .unwrap()
            .clone();
        let bytes = std::fs::read(request.file).unwrap();
        assert_eq!(bytes.len() as u64, request.size);
        let mut assets = self.assets.borrow_mut();
        let list = assets.entry(request.release_id).or_default();
        let asset = Asset {
            id: request.release_id * 100 + list.len() as u64 + 1,
            name: request.name.into(),
            state: "uploaded".into(),
            size: request.size,
            browser_download_url: format!(
                "https://github.com/{REPOSITORY}/releases/download/{}/{}",
                release.tag_name, request.name
            ),
        };
        self.bytes
            .borrow_mut()
            .insert(asset.browser_download_url.clone(), bytes);
        list.push(asset.clone());
        self.result(asset)
    }
    fn verify_asset(&self, request: VerifyAssetRequest<'_>) -> Result<(), PublisherError> {
        let bytes = self.bytes.borrow();
        let bytes = bytes.get(request.expected_url).unwrap();
        assert_eq!(crate::hex(&Sha256::digest(bytes)), request.sha256);
        assert_eq!(bytes.len() as u64, request.size);
        std::fs::write(request.output, bytes).unwrap();
        Ok(())
    }
    fn publish_draft(&self, id: u64) -> Result<Release, PublisherError> {
        self.write();
        let mut releases = self.releases.borrow_mut();
        let release = releases.values_mut().find(|r| r.id == id).unwrap();
        release.draft = false;
        self.result(release.clone())
    }
}
impl DiscoveryClient for Client {
    fn get_discovery(&self, branch: &str) -> Result<Option<DiscoveryHead>, PublisherError> {
        let expected = self.branch.borrow();
        assert_eq!(
            branch,
            if expected.is_empty() {
                "main"
            } else {
                expected.as_str()
            }
        );
        Ok(self.head.borrow().clone())
    }
    fn set_discovery(&self, request: SetDiscoveryRequest<'_>) -> Result<(), PublisherError> {
        self.write();
        assert_eq!(
            request.expected_sha,
            self.head.borrow().as_ref().map(|h| h.sha.as_str())
        );
        self.head.replace(Some(DiscoveryHead {
            sha: "c".repeat(40),
            bytes: request.bytes.into(),
        }));
        self.bytes
            .borrow_mut()
            .insert(self.raw_url(), request.bytes.into());
        self.result(())
    }
}
impl Downloader for Client {
    fn download(&self, request: DownloadRequest<'_>) -> Result<Downloaded, PublisherError> {
        self.requests.borrow_mut().push(request.url.into());
        if request.url.contains("/acme/") && self.dead_sources.get() {
            return Err(PublisherError::new("source retired"));
        }
        if !request.url.contains("/acme/") && self.fail_public.get() {
            return Err(PublisherError::new("public bytes unavailable"));
        }
        let bytes = self.bytes.borrow();
        let bytes = bytes
            .get(request.url)
            .ok_or_else(|| PublisherError::new("unknown fixture download"))?;
        if bytes.len() as u64 > request.max_bytes {
            return Err(PublisherError::new("download exceeds fixture limit"));
        }
        std::fs::write(request.output, bytes).unwrap();
        Ok(Downloaded {
            sha256: crate::hex(&Sha256::digest(bytes)),
            size: bytes.len() as u64,
        })
    }
}

pub(super) struct Fixture {
    pub(super) root: tempfile::TempDir,
    pub(super) request: PathBuf,
    pub(super) state: PathBuf,
    pub(super) private: PathBuf,
    pub(super) client: Client,
}
impl Fixture {
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let base = std::fs::canonicalize(root.path()).unwrap();
        let private = base.join("private.pem");
        std::fs::write(&private, PRIVATE).unwrap();
        std::fs::write(base.join("public.pem"), PUBLIC).unwrap();
        let archive = b"archive";
        let source = "https://github.com/acme/provider/releases/download/v1/provider.tgz";
        let submission = json!({"schema_version":1,"package":{
            "agent":{"id":"acme","name":"Acme","version":"1.0.0","description":"Agent","license":"MIT","repository":"https://github.com/acme/provider","distribution":{"binary":{"linux-x86_64":{"archive":source,"cmd":"bin/provider","sha256":crate::hex(&Sha256::digest(archive))}}}},
            "host":{"publisher":"acme","compatibility":{"min_app_version":"0.12.0"},"assets":{"icon":"icon.svg","readme":"README.md","license":"LICENSE"}}},
            "source":{"repository":"https://github.com/acme/provider","commit":"a".repeat(40),"tag":"v1"},"changelog":"Release"});
        std::fs::write(
            base.join("submission.json"),
            serde_json::to_vec(&submission).unwrap(),
        )
        .unwrap();
        let output=std::process::Command::new("node").args(["-e","const n=Math.floor(Date.now()/1000)*1000;console.log(new Date(n-60000).toISOString().replace('.000Z','Z'));console.log(new Date(n+86400000).toISOString().replace('.000Z','Z'))"]).output().unwrap();
        let window = String::from_utf8(output.stdout).unwrap();
        let mut times = window.lines();
        let request = base.join("request.json");
        let value = json!({"schema_version":1,"repository":REPOSITORY,"key_id":"release-2026","discovery_branch":"main","generated_at":times.next().unwrap(),"expires_at":times.next().unwrap(),"previous_index":"bootstrap","public_key":"public.pem","publications":[{"submission":"submission.json"}]});
        std::fs::write(&request, serde_json::to_vec(&value).unwrap()).unwrap();
        let client = Client::default();
        client
            .bytes
            .borrow_mut()
            .insert(source.into(), archive.into());
        Self {
            root,
            request,
            state: base.join("state"),
            private,
            client,
        }
    }
    pub(super) fn prepare(&self) -> Result<PreparedPipeline, PublisherError> {
        let digest = crate::hex(&Sha256::digest(std::fs::read(&self.request).unwrap()));
        prepare_registry_publication(
            PipelineRequest::builder()
                .request(&self.request)
                .directory(&self.state)
                .repository(REPOSITORY)
                .registry_commit(COMMIT)
                .private_key(&self.private)
                .confirm_request_sha256(&digest)
                .build(),
        )
    }
    pub(super) fn run(&self) -> Result<PipelineReceipt, PublisherError> {
        run(&self.prepare()?, &self.client, &self.client, &self.client)
    }
    pub(super) fn request_value(&self) -> Value {
        serde_json::from_slice(&std::fs::read(&self.request).unwrap()).unwrap()
    }
    pub(super) fn write_request(&self, value: Value) {
        std::fs::write(&self.request, serde_json::to_vec(&value).unwrap()).unwrap();
    }
}

#[cfg(test)]
mod theme_tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Fixture {
        let fixture = Fixture::new();
        let base = fixture.request.parent().unwrap();
        let folder = base.join("theme");
        std::fs::create_dir(&folder).unwrap();
        let mut vars = serde_json::Map::new();
        for token in cadencr_plugin_core::theme::tokens::REQUIRED_TOKENS {
            vars.insert((*token).into(), json!("#000000"));
        }
        for pair in cadencr_plugin_core::theme::tokens::CONTRAST_PAIRS {
            vars.insert(pair.foreground.into(), json!("#ffffff"));
        }
        let schema: Value =
            serde_json::from_str(&cadencr_plugin_core::theme::schema::render()).unwrap();
        let xterm = schema["properties"]["xterm"]["properties"]
            .as_object()
            .unwrap()
            .keys()
            .map(|k| (k.clone(), json!("#ffffff")))
            .collect::<serde_json::Map<_, _>>();
        std::fs::write(
            folder.join("theme.json"),
            serde_json::to_vec(
                &json!({"label":"Midnight","appearance":"dark","cssVars":vars,"xterm":xterm}),
            )
            .unwrap(),
        )
        .unwrap();
        let archive = base.join("theme.tar.gz");
        let packed = cadencr_registry_core::pack_theme(
            cadencr_registry_core::PackThemeRequest::builder()
                .directory(&folder)
                .output(&archive)
                .build(),
        )
        .unwrap();
        let source = "https://github.com/acme/themes/releases/download/v1/theme.tar.gz";
        let submission = json!({"schema_version":2,"package":{"kind":"theme","package":{"theme":{"id":"midnight","name":"Midnight","description":"Dark theme","version":"1.0.0","license":"MIT","repository":"https://github.com/acme/themes","document_version":1,"distribution":{"archive":source,"sha256":packed.sha256}},"host":{"publisher":"acme","compatibility":{"min_app_version":"1.0.0"}}}},"source":{"repository":"https://github.com/acme/themes","commit":"a".repeat(40),"tag":"v1"},"changelog":"Theme release"});
        std::fs::write(
            base.join("submission.json"),
            serde_json::to_vec(&submission).unwrap(),
        )
        .unwrap();
        fixture
            .client
            .bytes
            .borrow_mut()
            .insert(source.into(), std::fs::read(archive).unwrap());
        fixture.client.branch.replace("marketplace-v2".into());
        let mut request = fixture.request_value();
        request["schema_version"] = json!(2);
        request["discovery_branch"] = json!("marketplace-v2");
        fixture.write_request(request);
        fixture
    }

    /// The theme fixture with an icon and a one-image gallery attached.
    fn fixture_with_media() -> (Fixture, Value) {
        let fixture = fixture();
        let base = fixture.request.parent().unwrap();
        let path = base.join("submission.json");
        let mut submission: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let release = "https://github.com/acme/themes/releases/download/v1";
        let (icon, shot) = (
            crate::media::tests::png(128, 128),
            crate::media::tests::png(1600, 1000),
        );
        submission["media"] = crate::media::tests::submission_media(
            release,
            &[
                ("icon.png", &icon, 128, 128),
                ("shot.png", &shot, 1600, 1000),
            ],
        );
        submission["media"]["gallery"][0]["caption"] = json!("Midnight in a conversation");
        std::fs::write(&path, serde_json::to_vec(&submission).unwrap()).unwrap();
        let mut bytes = fixture.client.bytes.borrow_mut();
        bytes.insert(format!("{release}/icon.png"), icon);
        bytes.insert(format!("{release}/shot.png"), shot);
        drop(bytes);
        (fixture, submission)
    }

    /// Point the fixture's request and discovery at `branch`.
    fn use_channel(fixture: &Fixture, branch: &str) {
        fixture.client.branch.replace(branch.into());
        let mut request = fixture.request_value();
        request["discovery_branch"] = json!(branch);
        fixture.write_request(request);
    }

    /// Turn the fixture's request into an empty renewal of `catalog`.
    fn renew_from(fixture: &mut Fixture, catalog: &[u8], state: &str) {
        let base = fixture.request.parent().unwrap().to_path_buf();
        std::fs::write(base.join("previous.json"), catalog).unwrap();
        let mut request = fixture.request_value();
        request["previous_index"] = json!("previous.json");
        request["publications"] = json!([]);
        let timestamp =
            chrono::DateTime::parse_from_rfc3339(request["generated_at"].as_str().unwrap())
                .unwrap()
                + chrono::Duration::seconds(1);
        request["generated_at"] =
            json!(timestamp.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        fixture.write_request(request);
        fixture.state = base.join(state);
    }

    fn signed_packages(fixture: &Fixture) -> (Vec<u8>, Value) {
        let catalog = std::fs::read(fixture.state.join("managed-index.json")).unwrap();
        let document: Value = serde_json::from_slice(&catalog).unwrap();
        (catalog, document["signed"]["packages"].clone())
    }

    #[test]
    fn released_client_channels_never_receive_listing_media() {
        for branch in [
            cadencr_registry_core::LEGACY_DISCOVERY_BRANCH,
            cadencr_registry_core::ADMINISTRATIVE_DISCOVERY_BRANCH,
        ] {
            let (fixture, _) = fixture_with_media();
            use_channel(&fixture, branch);
            fixture.run().unwrap();
            let (_, packages) = signed_packages(&fixture);
            assert_eq!(packages.as_array().unwrap().len(), 1, "{branch}");
            assert_eq!(packages[0]["kind"], "theme");
            // The images are still mirrored: harmless assets no catalog names.
            let bytes = fixture.client.bytes.borrow();
            assert!(
                bytes.keys().any(|url| url.contains("/media-icon-")),
                "{branch}"
            );
        }
    }

    #[test]
    fn theme_media_is_signed_into_the_media_channel_and_renewed_there_only() {
        let (mut fixture, submission) = fixture_with_media();
        use_channel(&fixture, cadencr_registry_core::MEDIA_DISCOVERY_BRANCH);
        fixture.run().unwrap();
        let (catalog, packages) = signed_packages(&fixture);
        let packages = packages.as_array().unwrap().clone();
        assert_eq!(packages.len(), 2);
        assert_eq!(packages[0]["kind"], "theme");
        let midnight = cadencr_registry_core::MediaTarget {
            kind: "theme".into(),
            id: "midnight".into(),
            version: "1.0.0".into(),
        };
        let media = cadencr_registry_core::listing_media(&packages, &midnight)
            .expect("signed media follows its theme");
        let release =
            format!("https://github.com/{REPOSITORY}/releases/download/theme-midnight-v1.0.0");
        let icon = media.icon.as_ref().unwrap();
        assert_eq!(
            icon.url,
            format!("{release}/media-icon-{}.png", icon.sha256)
        );
        assert_eq!(icon.sha256, submission["media"]["icon"]["sha256"]);
        let shot = media
            .image(cadencr_registry_core::MediaSlot::Gallery(1))
            .unwrap();
        assert_eq!(
            shot.url,
            format!("{release}/media-gallery-1-{}.png", shot.sha256)
        );
        assert_eq!(shot.caption.as_deref(), Some("Midnight in a conversation"));
        // The mirrored images are the published release's own assets.
        for image in [icon, shot] {
            let bytes = fixture.client.bytes.borrow();
            cadencr_registry_core::verify_media_bytes(&bytes[&image.url], image).unwrap();
        }
        // Renewal keeps the media verbatim without its author's release.
        renew_from(&mut fixture, &catalog, "renewal-state");
        fixture.client.dead_sources.set(true);
        fixture.run().unwrap();
        assert_eq!(signed_packages(&fixture).1, json!(packages));
        // A media-bearing baseline never feeds a released client channel.
        renew_from(&mut fixture, &catalog, "admin-state");
        use_channel(
            &fixture,
            cadencr_registry_core::ADMINISTRATIVE_DISCOVERY_BRANCH,
        );
        let error = fixture
            .prepare()
            .err()
            .expect("media refused on the admin channel");
        assert!(
            error.to_string().contains("marketplace-v2-media"),
            "{error}"
        );
    }

    #[test]
    fn theme_publication_replays_and_renews_without_source_archives() {
        let mut fixture = fixture();
        fixture.client.lose_responses.set(true);
        fixture.run().unwrap();
        let catalog = std::fs::read(fixture.state.join("managed-index.json")).unwrap();
        let document: Value = serde_json::from_slice(&catalog).unwrap();
        assert_eq!(document["signed"]["schema_version"], 2);
        assert_eq!(document["signed"]["packages"][0]["kind"], "theme");
        let writes = fixture.client.writes.get();
        fixture.run().unwrap();
        assert_eq!(fixture.client.writes.get(), writes);
        fixture.client.lose_responses.set(false);
        let base = fixture.request.parent().unwrap();
        std::fs::write(base.join("previous.json"), &catalog).unwrap();
        let mut request = fixture.request_value();
        request["previous_index"] = json!("previous.json");
        request["publications"] = json!([]);
        let timestamp =
            chrono::DateTime::parse_from_rfc3339(request["generated_at"].as_str().unwrap())
                .unwrap()
                + chrono::Duration::seconds(1);
        request["generated_at"] =
            json!(timestamp.to_rfc3339_opts(chrono::SecondsFormat::Secs, true));
        fixture.write_request(request);
        fixture.state = base.join("renewal-state");
        fixture.client.dead_sources.set(true);
        fixture.run().unwrap();
        let renewed: Value = serde_json::from_slice(
            &std::fs::read(fixture.state.join("managed-index.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(
            renewed["signed"]["packages"],
            document["signed"]["packages"]
        );
    }
}
