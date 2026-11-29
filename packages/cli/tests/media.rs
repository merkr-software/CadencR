use std::path::Path;
use std::process::Command;

use cadencr_plugin_core::raster::test_support::png;
use serde_json::{json, Value};

const RELEASE: &str = "https://github.com/acme/themes/releases/download/v1";

fn cadencr() -> Command {
    Command::new(env!("CARGO_BIN_EXE_cadencr"))
}

fn inspect(file: &Path, name: &str, extra: &[&str]) -> Value {
    let output = cadencr()
        .args(["--json", "registry", "inspect-media", "--file"])
        .arg(file)
        .args(["--url", &format!("{RELEASE}/{name}")])
        .args(extra)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn authors_inspect_validate_and_plan_listing_media() {
    let root = tempfile::tempdir().unwrap();
    let (icon_path, shot_path) = (root.path().join("icon.png"), root.path().join("shot.png"));
    let icon_bytes = png(512, 512);
    std::fs::write(&icon_path, &icon_bytes).unwrap();
    std::fs::write(&shot_path, png(1600, 1000)).unwrap();
    let icon = inspect(&icon_path, "icon.png", &[]);
    assert_eq!(
        icon,
        json!({"url":format!("{RELEASE}/icon.png"),"sha256":icon["sha256"],"size":icon_bytes.len(),
            "media_type":"image/png","width":512,"height":512})
    );
    assert_eq!(icon["sha256"].as_str().unwrap().len(), 64);
    let shot = inspect(
        &shot_path,
        "shot.png",
        &["--caption", "Ember in a conversation"],
    );
    assert_eq!(shot["caption"], "Ember in a conversation");
    assert_eq!(
        (shot["width"].as_u64(), shot["height"].as_u64()),
        (Some(1600), Some(1000))
    );

    let submission = json!({"schema_version":2,"package":{"kind":"theme","package":{"theme":{
            "id":"ember","name":"Ember","description":"Warm theme","version":"1.0.0",
            "repository":"https://github.com/acme/themes","license":"MIT","document_version":1,
            "distribution":{"archive":format!("{RELEASE}/theme.tar.gz"),"sha256":"a".repeat(64)}},
            "host":{"publisher":"acme","compatibility":{"min_app_version":"1.0.0"}}}},
        "media":{"icon":icon,"gallery":[shot]},
        "source":{"repository":"https://github.com/acme/themes","commit":"a".repeat(40),"tag":"v1"},
        "changelog":"Release"});
    let path = root.path().join("submission.json");
    std::fs::write(&path, serde_json::to_vec(&submission).unwrap()).unwrap();
    let valid = cadencr()
        .args(["registry", "validate-submission"])
        .arg(&path)
        .output()
        .unwrap();
    assert!(
        valid.status.success(),
        "{}",
        String::from_utf8_lossy(&valid.stderr)
    );
    let plan_path = root.path().join("plan.json");
    let planned = cadencr()
        .args(["registry", "plan-publication", "--submission"])
        .arg(&path)
        .args(["--repository", "cadencr/registry", "--output"])
        .arg(&plan_path)
        .output()
        .unwrap();
    assert!(
        planned.status.success(),
        "{}",
        String::from_utf8_lossy(&planned.stderr)
    );
    let plan: Value = serde_json::from_slice(&std::fs::read(&plan_path).unwrap()).unwrap();
    let targets: Vec<&str> = plan["targets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|target| target["target"].as_str().unwrap())
        .collect();
    assert_eq!(targets, ["theme", "media:icon", "media:gallery-1"]);
    assert_eq!(
        plan["mirrored_media"]["package"]["media"]["icon"]["url"],
        format!(
            "https://github.com/cadencr/registry/releases/download/theme-ember-v1.0.0/media-icon-{}.png",
            plan["mirrored_media"]["package"]["media"]["icon"]["sha256"].as_str().unwrap()
        )
    );

    // A gallery image hosted outside the package's release is refused.
    let mut elsewhere = submission;
    elsewhere["media"]["gallery"][0]["url"] =
        json!("https://github.com/acme/themes/releases/download/v2/shot.png");
    std::fs::write(&path, serde_json::to_vec(&elsewhere).unwrap()).unwrap();
    let refused = cadencr()
        .args(["registry", "validate-submission"])
        .arg(&path)
        .output()
        .unwrap();
    assert_eq!(refused.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&refused.stderr).contains("media.gallery[0]"));
}

#[test]
fn inspect_media_refuses_files_that_are_not_images() {
    let root = tempfile::tempdir().unwrap();
    let svg = root.path().join("icon.svg");
    std::fs::write(&svg, "<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
    let output = cadencr()
        .args(["--json", "registry", "inspect-media", "--file"])
        .arg(&svg)
        .args(["--url", &format!("{RELEASE}/icon.svg")])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    let error: Value = serde_json::from_slice(&output.stderr).unwrap();
    assert_eq!(error["code"], "MEDIA_INSPECTION_FAILED");
    assert!(output.stdout.is_empty());
}
