//! A project's preferred machine (`preferred_machine`), one value across the
//! mesh: projects are matched by origin identity, the latest change wins
//! ("No preference" included), and every machine relays every record it
//! holds in its sync payload (`SyncPayload::project_pins`).
//!
//! The settings file stays what everything reads (Project Settings, Auto).
//! Each machine keeps the latest record per repository (`mesh_project_pins`,
//! also for repositories it does not hold yet) and, per local project, the
//! value last brought in line (`mesh_project_pin_baselines`). Reconciling a
//! settings file compares the three ([`rule::decide`]): a file that moved
//! from its baseline was changed here and is published, stamped now; a
//! record that differs from it was changed elsewhere and is written to the
//! file. A project seen for the first time (added, cloned, or pinned before
//! the mesh shared pins) takes an existing record over the value it brought,
//! and publishes that value as the oldest possible change when there is none.
//!
//! Reconciling runs when this machine writes the setting (UI, MCP, the
//! settings file editor), when a sync brings a newer record, and at the start
//! of every sync round while the machine has peers (which catches a hand
//! edit, a clone, or an origin found later). Projects without an origin keep
//! a local-only setting.

mod reconcile;
mod rule;
mod store;

use std::collections::{HashMap, HashSet};

use super::wire::ProjectPinRecord;
use crate::domain::mesh::state::MeshState;
use crate::domain::projects::remote_identity;
use crate::error::AppError;
use reconcile::Outcome;

pub use rule::HELD_BEFORE;

/// Every record this machine holds, for its sync payload.
pub async fn outgoing(state: &MeshState) -> Result<Vec<ProjectPinRecord>, AppError> {
    store::list(&state.read_pool).await
}

/// The preferred machine the mesh holds for repository `identity` (an origin
/// identity), for a placement asked about a project this machine lacks.
pub async fn pinned_for_origin(
    state: &MeshState,
    identity: &str,
) -> Result<Option<String>, AppError> {
    let origin = remote_identity::parse_identity(identity)
        .map_err(|why| AppError::BadRequest(format!("invalid origin identity: {why}")))?
        .lookup_key();
    let record = store::get(&state.read_pool, &origin).await?;
    Ok(record.map(|r| r.node_id).filter(|id| !id.is_empty()))
}

/// Merge the records a peer sent, then bring the local projects of the
/// repositories that changed in line. A record this build cannot read (one
/// from a later build, say) is left out, not the whole sync.
pub async fn merge(state: &MeshState, records: &[ProjectPinRecord]) -> Result<(), AppError> {
    let mut accepted = Vec::with_capacity(records.len());
    let mut refused = Vec::new();
    for record in records {
        match rule::checked(record) {
            Ok(record) => accepted.push(record),
            Err(error) => refused.push(error.to_string()),
        }
    }
    if let Some(first) = refused.first() {
        tracing::warn!(
            count = refused.len(),
            first = %first,
            "left out preferred machines a peer sent"
        );
    }
    let _pins = state.node.net().pins.lock().await;
    let held = by_origin(store::list(&state.read_pool).await?);
    let mut stored = HashSet::new();
    for record in accepted {
        // Read first: most syncs only echo what is held, and the single
        // writer is not taken for that.
        if rule::wins(&record, held.get(&record.origin))
            && store::store_if_newer(&state.write_pool, &record).await?
        {
            stored.insert(record.origin);
        }
    }
    if !stored.is_empty() {
        reconcile_locked(state, Some(&stored)).await?;
    }
    Ok(())
}

/// Bring every local project with an origin in line with the records.
pub async fn reconcile(state: &MeshState) -> Result<(), AppError> {
    let _pins = state.node.net().pins.lock().await;
    reconcile_locked(state, None).await
}

fn by_origin(records: Vec<ProjectPinRecord>) -> HashMap<String, ProjectPinRecord> {
    records
        .into_iter()
        .map(|record| (record.origin.clone(), record))
        .collect()
}

/// A settings file that cannot be read or written, or that projects of
/// different repositories share, is skipped and retried next round. Its error
/// is the one Project Settings and Auto meet reading the same file, or the
/// one a change of that pin here answers with ([`note_local_change`]).
async fn reconcile_locked(
    state: &MeshState,
    only: Option<&HashSet<String>>,
) -> Result<(), AppError> {
    let self_id = state.node.self_id(&state.pools()).await?;
    let records = by_origin(store::list(&state.read_pool).await?);
    let projects = store::local_projects(&state.read_pool).await?;
    for group in reconcile::files(projects)? {
        let result = match group.file {
            Ok(file) if only.is_some_and(|only| !only.contains(&file.origin)) => continue,
            Ok(file) => reconcile::reconcile_file(state, &self_id, &records, &file, false)
                .await
                .map(|_| ()),
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            tracing::warn!(
                %error,
                "could not bring a project's preferred machine in line with the mesh"
            );
        }
    }
    Ok(())
}

/// Project `project_id`'s `preferred_machine` was just changed here: publish
/// it at once, stamped now, and sync. A failure is the caller's to report.
pub async fn note_local_change(state: &MeshState, project_id: i64) -> Result<(), AppError> {
    let _pins = state.node.net().pins.lock().await;
    let projects = store::local_projects(&state.read_pool).await?;
    let Some(group) = reconcile::files(projects)?
        .into_iter()
        .find(|group| group.ids.contains(&project_id))
    else {
        // No origin: a setting of this machine only.
        return Ok(());
    };
    let file = group.file?;
    let self_id = state.node.self_id(&state.pools()).await?;
    let records = by_origin(store::list(&state.read_pool).await?);
    let outcome = reconcile::reconcile_file(state, &self_id, &records, &file, true).await?;
    if outcome == Outcome::Published {
        state.node.net().wake_sync();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::mesh::state::MeshContext;
    use crate::domain::mesh::sync::{apply_payload, build_payload};
    use crate::domain::mesh::wire::SyncPayload;
    use crate::domain::settings_allowlist::PREFERRED_MACHINE_KEY;
    use crate::domain::settings_store;

    const ORIGIN: &str = "github.com/acme/tool";

    async fn machine() -> MeshContext {
        MeshContext::quiet(crate::shared::test_query_plan::migrated_pool().await)
    }

    async fn id_of(state: &MeshState) -> String {
        state.node.self_id(&state.pools()).await.unwrap()
    }

    /// A project of `ORIGIN` on `state`. Settings files are named after the
    /// project, and every machine of a test shares one settings folder.
    async fn project(state: &MeshState, name: &str) -> i64 {
        let dir = tempfile::tempdir().unwrap().keep();
        let project = crate::domain::projects::service::create_project(
            &state.write_pool,
            name,
            dir.to_str().unwrap(),
        )
        .await
        .unwrap();
        sqlx::query("UPDATE projects SET origin_url = ?, origin_identity = ? WHERE id = ?")
            .bind(format!("https://{ORIGIN}.git"))
            .bind(ORIGIN)
            .bind(project.id)
            .execute(&state.write_pool)
            .await
            .unwrap();
        project.id
    }

    async fn pin(state: &MeshState, project_id: i64) -> String {
        settings_store::project_get(&state.read_pool, project_id, PREFERRED_MACHINE_KEY)
            .await
            .unwrap()
            .unwrap_or_default()
    }

    /// What the UI, `PUT /api/projects/{id}/settings` and MCP do.
    async fn set_pin(state: &MeshState, project_id: i64, node_id: &str) {
        settings_store::project_set(
            &state.write_pool,
            project_id,
            PREFERRED_MACHINE_KEY,
            node_id,
        )
        .await
        .unwrap();
        note_local_change(state, project_id).await.unwrap();
    }

    /// One sync exchange: `from` sends, `to` merges and answers.
    async fn sync(from: &MeshContext, to: &MeshContext) {
        let sent = build_payload(from, Vec::new()).await.unwrap();
        let answer = crate::domain::mesh::sync_runner::answer_sync(to, &id_of(from).await, &sent)
            .await
            .unwrap();
        apply_payload(from, &id_of(to).await, &answer)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_change_on_one_machine_appears_on_the_other_and_a_clear_too() {
        let (a, b) = (machine().await, machine().await);
        let (on_a, on_b) = (project(&a, "tool-a").await, project(&b, "tool-b").await);
        let studio = id_of(&b).await;
        set_pin(&a, on_a, &studio).await;
        sync(&a, &b).await;
        assert_eq!(pin(&b, on_b).await, studio);

        set_pin(&b, on_b, "").await;
        sync(&b, &a).await;
        assert_eq!(pin(&a, on_a).await, "", "No preference travels too");
        // Nothing moves back: both hold the same latest record.
        sync(&a, &b).await;
        assert_eq!(
            (pin(&a, on_a).await, pin(&b, on_b).await),
            (String::new(), String::new())
        );
    }

    #[tokio::test]
    async fn concurrent_changes_converge_to_the_latest_whatever_the_order() {
        for b_sends_first in [false, true] {
            let (a, b) = (machine().await, machine().await);
            let (on_a, on_b) = (
                project(&a, &format!("conc-a-{b_sends_first}")).await,
                project(&b, &format!("conc-b-{b_sends_first}")).await,
            );
            let (id_a, id_b) = (id_of(&a).await, id_of(&b).await);
            set_pin(&a, on_a, &id_a).await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            set_pin(&b, on_b, &id_b).await;
            if b_sends_first {
                sync(&b, &a).await;
            } else {
                sync(&a, &b).await;
            }
            assert_eq!(pin(&a, on_a).await, id_b, "b_sends_first={b_sends_first}");
            assert_eq!(pin(&b, on_b).await, id_b, "b_sends_first={b_sends_first}");
        }
    }

    #[tokio::test]
    async fn a_machine_without_the_project_keeps_the_record_and_a_later_clone_takes_it() {
        let (a, c) = (machine().await, machine().await);
        let on_a = project(&a, "relay-a").await;
        let studio = id_of(&a).await;
        set_pin(&a, on_a, &studio).await;
        sync(&a, &c).await;
        assert_eq!(store::list(&c.read_pool).await.unwrap().len(), 1);

        // The clone's portable settings bring an older value: the record wins.
        let on_c = project(&c, "relay-c").await;
        settings_store::project_set(&c.write_pool, on_c, PREFERRED_MACHINE_KEY, &id_of(&c).await)
            .await
            .unwrap();
        reconcile(&c).await.unwrap();
        assert_eq!(pin(&c, on_c).await, studio);
        // And it is in line from then on: no change is published from it.
        reconcile(&c).await.unwrap();
        assert_eq!(
            store::list(&c.read_pool).await.unwrap()[0].changed_by,
            studio
        );
    }

    #[tokio::test]
    async fn a_pin_set_before_the_mesh_shared_pins_is_published_as_the_oldest_change() {
        let (a, b) = (machine().await, machine().await);
        let (on_a, on_b) = (project(&a, "legacy-a").await, project(&b, "legacy-b").await);
        let studio = id_of(&b).await;
        settings_store::project_set(&a.write_pool, on_a, PREFERRED_MACHINE_KEY, &studio)
            .await
            .unwrap();
        reconcile(&a).await.unwrap();
        reconcile(&b).await.unwrap();
        sync(&a, &b).await;
        assert_eq!(pin(&b, on_b).await, studio);
        let held = store::list(&b.read_pool).await.unwrap();
        assert_eq!(held[0].changed_at, HELD_BEFORE);
        // Any change made since outranks it.
        set_pin(&b, on_b, "").await;
        sync(&b, &a).await;
        assert_eq!(pin(&a, on_a).await, "");
    }

    #[tokio::test]
    async fn a_peer_on_the_previous_build_is_ignored_without_error() {
        let (a, b) = (machine().await, machine().await);
        let on_b = project(&b, "old-b").await;
        let studio = id_of(&b).await;
        set_pin(&b, on_b, &studio).await;
        // What the previous build sends: no `project_pins` key.
        let mut old = serde_json::to_value(build_payload(&a, Vec::new()).await.unwrap()).unwrap();
        old.as_object_mut().unwrap().remove("project_pins");
        let old: SyncPayload = serde_json::from_value(old).unwrap();
        apply_payload(&b, &id_of(&a).await, &old).await.unwrap();
        assert_eq!(pin(&b, on_b).await, studio, "B keeps its own value");
        // What it receives: an extra key its SyncPayload (no
        // `deny_unknown_fields`, as here) leaves aside.
        let mut sent = serde_json::to_value(build_payload(&b, Vec::new()).await.unwrap()).unwrap();
        assert!(sent["project_pins"].is_array());
        sent["a_later_field"] = serde_json::json!([1]);
        serde_json::from_value::<SyncPayload>(sent).unwrap();
    }

    #[tokio::test]
    async fn a_record_this_build_cannot_read_is_left_out_not_the_sync() {
        let (a, b) = (machine().await, machine().await);
        let on_b = project(&b, "unread-b").await;
        let mut sent = build_payload(&a, Vec::new()).await.unwrap();
        let good = ProjectPinRecord {
            origin: ORIGIN.into(),
            node_id: id_of(&a).await,
            changed_at: "2026-12-12T09:00:00.000Z".into(),
            changed_by: id_of(&a).await,
        };
        let unreadable = ProjectPinRecord {
            origin: "a later identity format".into(),
            ..good.clone()
        };
        sent.project_pins = vec![unreadable, good.clone()];
        apply_payload(&b, &id_of(&a).await, &sent).await.unwrap();
        assert_eq!(store::list(&b.read_pool).await.unwrap(), vec![good]);
        assert_eq!(pin(&b, on_b).await, id_of(&a).await);
    }

    /// Projects of one name share one settings file: an adoption moves the
    /// file for all of them, and none republishes it as its own change.
    #[tokio::test]
    async fn projects_sharing_a_settings_file_adopt_once_and_republish_nothing() {
        let (a, b) = (machine().await, machine().await);
        let on_a = project(&a, "shared-a").await;
        let (first, second) = (project(&b, "shared-b").await, project(&b, "shared-b").await);
        let studio = id_of(&a).await;
        // Both already in line (no pin) before the change arrives.
        reconcile(&b).await.unwrap();
        set_pin(&a, on_a, &studio).await;
        sync(&a, &b).await;
        reconcile(&b).await.unwrap();
        assert_eq!(
            (pin(&b, first).await, pin(&b, second).await),
            (studio.clone(), studio.clone())
        );
        let held = store::list(&b.read_pool).await.unwrap();
        assert_eq!(held.len(), 1);
        assert_eq!(held[0].changed_by, studio, "B republished nothing");
    }

    #[tokio::test]
    async fn a_settings_file_shared_by_two_repositories_is_refused_not_mixed() {
        let b = machine().await;
        let mine = project(&b, "mixed").await;
        let other = project(&b, "mixed").await;
        sqlx::query("UPDATE projects SET origin_identity = 'github.com/acme/other' WHERE id = ?")
            .bind(other)
            .execute(&b.write_pool)
            .await
            .unwrap();
        settings_store::project_set(&b.write_pool, mine, PREFERRED_MACHINE_KEY, &id_of(&b).await)
            .await
            .unwrap();
        let error = note_local_change(&b, mine).await.unwrap_err();
        assert_eq!(error.code(), "PROJECT_PIN_SHARED_SETTINGS_FILE");
        reconcile(&b).await.unwrap();
        assert!(store::list(&b.read_pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn the_pin_of_a_repository_this_machine_lacks_is_known() {
        let (a, c) = (machine().await, machine().await);
        let on_a = project(&a, "lacks-a").await;
        let studio = id_of(&a).await;
        set_pin(&a, on_a, &studio).await;
        sync(&a, &c).await;
        assert_eq!(pinned_for_origin(&c, ORIGIN).await.unwrap(), Some(studio));
        set_pin(&a, on_a, "").await;
        sync(&a, &c).await;
        assert_eq!(pinned_for_origin(&c, ORIGIN).await.unwrap(), None);
    }
}
