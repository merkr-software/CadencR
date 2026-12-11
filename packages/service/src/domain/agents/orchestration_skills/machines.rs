//! The machine a spawning skill targets (`--machine=<node id>`), resolved by
//! the caller before expansion: this machine and the target, by name, plus
//! the invoking session's cross-machine id for the brief.

const CROSS_MACHINE: &str = include_str!("prompts/cross_machine.md");

/// A machine of the mesh, as the expanded prompt names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MachineRef {
    pub id: String,
    pub name: String,
}

/// Where the session runs and where it is spawned from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillMachines {
    /// This machine.
    pub source: MachineRef,
    /// The `--machine` the user chose (this machine again when it names it).
    pub target: MachineRef,
    /// The invoking session's `agent_sessions.uuid`.
    pub session_uuid: String,
}

impl SkillMachines {
    pub fn crosses(&self) -> bool {
        self.source.id != self.target.id
    }

    /// The line of "Session configuration chosen by the user".
    pub(super) fn configuration_line(&self) -> String {
        let target = &self.target;
        if self.crosses() {
            format!(
                "- `node`: `{}` — **{}**, another machine of the mesh (see \"Cross-machine \
                 session\" below)",
                target.id, target.name
            )
        } else {
            format!(
                "- machine: this machine, **{}** (`{}`): omit `node`",
                target.name, target.id
            )
        }
    }

    /// The section that makes the work travel, or `None` on this machine.
    pub(super) fn cross_machine_section(&self) -> Option<String> {
        self.crosses().then(|| {
            CROSS_MACHINE
                .replace("{TARGET_NAME}", &self.target.name)
                .replace("{TARGET_ID}", &self.target.id)
                .replace("{SOURCE_NAME}", &self.source.name)
                .replace("{SOURCE_ID}", &self.source.id)
                .replace("{SESSION_UUID}", &self.session_uuid)
                .trim_end()
                .to_string()
        })
    }
}

#[cfg(test)]
pub(super) mod fixtures {
    use super::{MachineRef, SkillMachines};

    pub const SOURCE_ID: &str = "0b9f3c4e-1111-4aaa-8bbb-000000000001";
    pub const TARGET_ID: &str = "0b9f3c4e-2222-4aaa-8bbb-000000000002";
    pub const SESSION_UUID: &str = "5e55f0c1-3333-4ccc-8ddd-000000000003";

    pub fn machines(target_id: &str) -> SkillMachines {
        let name = if target_id == SOURCE_ID {
            "Studio"
        } else {
            "Linux box"
        };
        SkillMachines {
            source: MachineRef {
                id: SOURCE_ID.into(),
                name: "Studio".into(),
            },
            target: MachineRef {
                id: target_id.into(),
                name: name.into(),
            },
            session_uuid: SESSION_UUID.into(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::fixtures::{machines, SESSION_UUID, SOURCE_ID, TARGET_ID};

    #[test]
    fn only_another_machine_gets_the_cross_machine_section() {
        assert_eq!(machines(SOURCE_ID).cross_machine_section(), None);
        assert!(machines(SOURCE_ID)
            .configuration_line()
            .contains("this machine, **Studio**"));

        let section = machines(TARGET_ID).cross_machine_section().unwrap();
        for placeholder in ["{TARGET_", "{SOURCE_", "{SESSION_UUID}"] {
            assert!(!section.contains(placeholder), "unfilled {placeholder}");
        }
        assert!(section.contains(&format!("node: \"{TARGET_ID}\"")));
        assert!(section.contains(&format!(
            "`node: \"{SOURCE_ID}\"` and `session_uuid: \"{SESSION_UUID}\"`"
        )));
        assert!(section.contains("**Linux box**"));
    }
}
