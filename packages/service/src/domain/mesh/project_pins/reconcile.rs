//! Bringing local settings files in line with the records.
//!
//! The unit is a settings file, not a project: projects of one name share
//! one file ("same name = same configuration file"), so they share one value
//! and one baseline. Projects of different repositories sharing a file are
//! left out (their pin cannot be one value per repository).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;

use chrono::Utc;

use super::super::wire::ProjectPinRecord;
use super::rule::{self, Facts, Step};
use super::store::{self, LocalProject};
use crate::domain::mesh::state::MeshState;
use crate::domain::projects::remote_identity;
use crate::domain::settings_allowlist::PREFERRED_MACHINE_KEY;
use crate::domain::settings_store;
use crate::error::AppError;

/// The local projects with an origin that share one settings file.
pub struct File {
    pub origin: String,
    pub members: Vec<LocalProject>,
}

/// One settings file's projects, and whether they share a repository.
pub struct Group {
    pub ids: Vec<i64>,
    pub file: Result<File, AppError>,
}

impl File {
    /// The value last brought in line for this origin. Members can disagree
    /// (one renamed into this file brings its old file's): `local` when any
    /// member holds it, else the first one held; `None` when none is.
    fn baseline<'a>(&'a self, local: &'a str) -> Option<&'a str> {
        let mut held = self
            .members
            .iter()
            .filter(|member| member.baseline_origin.as_deref() == Some(self.origin.as_str()))
            .filter_map(|member| member.baseline.as_deref());
        let first = held.next()?;
        Some(if first == local || held.any(|value| value == local) {
            local
        } else {
            first
        })
    }
}

/// Where a settings file is: two names can be one file (names that differ
/// only by case, on a disk that ignores case), so an existing file is known
/// by its identity on disk, a missing one by its path.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum FileKey {
    OnDisk { device: u64, inode: u64 },
    Missing(PathBuf),
}

fn file_key(path: PathBuf) -> Result<FileKey, AppError> {
    use std::os::unix::fs::MetadataExt;
    match std::fs::metadata(&path) {
        Ok(metadata) => Ok(FileKey::OnDisk {
            device: metadata.dev(),
            inode: metadata.ino(),
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(FileKey::Missing(path)),
        Err(error) => Err(AppError::internal(format!(
            "cannot inspect the settings file {}: {error}",
            path.display()
        ))),
    }
}

/// Group `projects` by settings file. A file shared by projects of different
/// repositories is an error naming them.
pub fn files(projects: Vec<LocalProject>) -> Result<Vec<Group>, AppError> {
    let dir = settings_store::global_dir();
    let mut by_file: BTreeMap<FileKey, Vec<LocalProject>> = BTreeMap::new();
    for project in projects {
        let path = settings_store::paths::project_file_for_name(&dir, &project.name);
        by_file.entry(file_key(path)?).or_default().push(project);
    }
    Ok(by_file
        .into_values()
        .map(|members| Group {
            ids: members.iter().map(|member| member.id).collect(),
            file: file(members),
        })
        .collect())
}

fn file(members: Vec<LocalProject>) -> Result<File, AppError> {
    let mut origins = Vec::new();
    for member in &members {
        let origin = remote_identity::parse_identity(&member.origin_identity)
            .map_err(|why| AppError::internal(format!("stored origin identity: {why}")))?
            .lookup_key();
        if !origins.contains(&origin) {
            origins.push(origin);
        }
    }
    match origins.as_slice() {
        [origin] => Ok(File {
            origin: origin.clone(),
            members,
        }),
        _ => Err(AppError::coded(
            axum::http::StatusCode::CONFLICT,
            "PROJECT_PIN_SHARED_SETTINGS_FILE",
            format!(
                "Projects {} share one settings file (one name) but not one repository, so \
                 their preferred machine is not shared with your other machines; rename one",
                members
                    .iter()
                    .map(|member| member.id.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            ),
        )),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    Unchanged,
    Adopted,
    Published,
}

pub async fn reconcile_file(
    state: &MeshState,
    self_id: &str,
    records: &HashMap<String, ProjectPinRecord>,
    file: &File,
    changed_here: bool,
) -> Result<Outcome, AppError> {
    let first = file.members[0].id;
    let local = settings_store::project_get(&state.read_pool, first, PREFERRED_MACHINE_KEY)
        .await?
        .unwrap_or_default();
    let baseline = file.baseline(&local);
    let step = rule::decide(&Facts {
        origin: &file.origin,
        local: &local,
        baseline,
        record: records.get(&file.origin),
        changed_here,
        self_id,
        now: Utc::now(),
    })?;
    let pool = &state.write_pool;
    let (settled, outcome) = match step {
        Step::Settle(value) => (value, Outcome::Unchanged),
        Step::Adopt(value) => {
            // Only over the value read: a write made meanwhile (UI, MCP) is
            // kept, and the next reconcile publishes it.
            if value != local
                && !settings_store::project_set_if_current(
                    pool,
                    first,
                    PREFERRED_MACHINE_KEY,
                    &local,
                    &value,
                )
                .await?
            {
                return Ok(Outcome::Unchanged);
            }
            (value, Outcome::Adopted)
        }
        Step::Publish(record) => {
            if !store::store_if_newer(pool, &record).await? {
                // Under the pins lock nothing else stores: the record held
                // outranks a change stamped after it (a stamp past year 9999).
                return Err(AppError::internal(format!(
                    "the preferred machine changed here for {} could not outrank the one held",
                    file.origin
                )));
            }
            (record.node_id, Outcome::Published)
        }
    };
    for member in &file.members {
        let current = (
            member.baseline_origin.as_deref(),
            member.baseline.as_deref(),
        );
        if current != (Some(file.origin.as_str()), Some(settled.as_str())) {
            store::set_baseline(pool, member.id, &file.origin, &settled).await?;
        }
    }
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "github.com/acme/tool";

    fn member(id: i64, name: &str, baseline: Option<&str>) -> LocalProject {
        LocalProject {
            id,
            name: name.into(),
            origin_identity: ORIGIN.into(),
            baseline_origin: baseline.map(|_| ORIGIN.into()),
            baseline: baseline.map(str::to_string),
        }
    }

    #[test]
    fn a_member_holding_the_files_value_makes_it_the_baseline() {
        // P2 was renamed into P1's file and still holds its old file's value.
        let file = File {
            origin: ORIGIN.into(),
            members: vec![
                member(1, "tool", Some("old")),
                member(2, "tool", Some("now")),
            ],
        };
        assert_eq!(file.baseline("now"), Some("now"));
        assert_eq!(file.baseline("edited"), Some("old"));
        let fresh = File {
            origin: ORIGIN.into(),
            members: vec![member(3, "tool", None)],
        };
        assert_eq!(fresh.baseline("now"), None);
    }

    /// Names that differ only by case are one file on a disk that ignores
    /// case (macOS by default) and two elsewhere (Linux): grouped as the disk
    /// says.
    #[test]
    fn names_that_are_one_file_on_disk_are_one_group() {
        let dir = settings_store::global_dir();
        let upper = settings_store::paths::project_file_for_name(&dir, "CaseTool");
        let lower = settings_store::paths::project_file_for_name(&dir, "casetool");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&upper, "{}").unwrap();
        let one_file = lower.exists();
        let groups = files(vec![
            member(1, "CaseTool", None),
            member(2, "casetool", None),
        ])
        .unwrap();
        assert_eq!(groups.len(), if one_file { 1 } else { 2 });
        let missing = files(vec![member(3, "absent", None), member(4, "absent", None)]).unwrap();
        assert_eq!(missing.len(), 1, "a missing file is known by its path");
    }
}
