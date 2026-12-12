//! Whether this machine runs on battery, for the load it advertises:
//! placement prefers a machine on AC power.
//!
//! macOS: `pmset -g batt` names the power source ("Now drawing from 'AC
//! Power'"). Linux: the `Mains` supplies of `/sys/class/power_supply` say
//! whether an adapter is plugged in; without one (a laptop charged over
//! USB-C only), the battery's own `status` does. A peripheral's supply (a
//! wireless mouse's battery, a tablet's charger: `scope` `Device`) powers
//! that peripheral, not the machine, and is left out, as UPower does. An
//! entry that cannot be read is left out too, and logged with its path when
//! it stops answering: the others still decide. `None` whenever it cannot be told: a desktop without
//! power supply entries, an unreadable directory, a failed command.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// `pmset` answers in milliseconds; past this the answer is unknown.
const PMSET_TIMEOUT: Duration = Duration::from_secs(3);
const LINUX_POWER_SUPPLY_DIR: &str = "/sys/class/power_supply";

/// The one platform boundary of this module.
pub async fn on_battery() -> Option<bool> {
    if cfg!(target_os = "macos") {
        macos_on_battery().await
    } else {
        linux_on_battery(Path::new(LINUX_POWER_SUPPLY_DIR)).await
    }
}

async fn macos_on_battery() -> Option<bool> {
    let mut command = tokio::process::Command::new("/usr/bin/pmset");
    command
        .args(["-g", "batt"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    match crate::shared::bounded_command::capture_bounded(command, PMSET_TIMEOUT).await {
        Ok(output) if output.status.success() => {
            pmset_on_battery(&String::from_utf8_lossy(&output.stdout))
        }
        Ok(output) => {
            tracing::info!(status = %output.status, "pmset failed; power source unknown");
            None
        }
        Err(error) => {
            tracing::info!(%error, "cannot run pmset; power source unknown");
            None
        }
    }
}

/// The power source `pmset -g batt` reports on its first line.
pub fn pmset_on_battery(output: &str) -> Option<bool> {
    let first = output.lines().next()?;
    if first.contains("'Battery Power'") {
        Some(true)
    } else if first.contains("'AC Power'") || first.contains("'UPS Power'") {
        Some(false)
    } else {
        None
    }
}

/// One entry of `/sys/class/power_supply`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PowerSupply {
    /// `type`: `Mains`, `Battery`, `USB`…
    pub kind: String,
    /// `online`: `Some(true)` when `1`; `None` when the entry has none.
    pub online: Option<bool>,
    /// A battery's `status`: `Discharging`, `Charging`, `Full`, `Not charging`…
    pub status: Option<String>,
}

async fn linux_on_battery(dir: &Path) -> Option<bool> {
    match read_supplies(dir).await {
        Ok(supplies) => {
            report_unreadable(dir, &supplies.unreadable);
            supplies_on_battery(&supplies.readable)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => {
            tracing::info!(path = %dir.display(), %error, "cannot read power supplies; power source unknown");
            None
        }
    }
}

/// The entries of each power supply directory that could not be read last
/// time: the power source is read again every 30 s, and an entry that stays
/// unreadable warns once, when it stops answering, then only at debug level.
static UNREADABLE: Mutex<BTreeMap<PathBuf, BTreeSet<PathBuf>>> = Mutex::new(BTreeMap::new());

fn report_unreadable(dir: &Path, unreadable: &[(PathBuf, std::io::Error)]) {
    let mut known = UNREADABLE.lock().unwrap_or_else(PoisonError::into_inner);
    let now: BTreeSet<PathBuf> = unreadable.iter().map(|(path, _)| path.clone()).collect();
    let before = known.insert(dir.to_path_buf(), now).unwrap_or_default();
    for (path, error) in unreadable {
        if before.contains(path) {
            tracing::debug!(path = %path.display(), %error, "power supply still unreadable");
        } else {
            tracing::warn!(path = %path.display(), %error, "cannot read a power supply; it is left out of the power source");
        }
    }
}

/// The entries of the power supply directory: those read, and those that
/// could not be (a peripheral that stopped answering), with why.
#[derive(Default)]
struct Supplies {
    readable: Vec<PowerSupply>,
    unreadable: Vec<(PathBuf, std::io::Error)>,
}

async fn read_supplies(dir: &Path) -> std::io::Result<Supplies> {
    let mut supplies = Supplies::default();
    let mut entries = tokio::fs::read_dir(dir).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        match read_supply(&path).await {
            Ok(Some(supply)) => supplies.readable.push(supply),
            Ok(None) => {}
            Err(error) => supplies.unreadable.push((path, error)),
        }
    }
    Ok(supplies)
}

/// One entry; `None` for a peripheral's supply or one without a type.
async fn read_supply(path: &Path) -> std::io::Result<Option<PowerSupply>> {
    if read_trimmed(&path.join("scope")).await?.as_deref() == Some("Device") {
        return Ok(None);
    }
    let Some(kind) = read_trimmed(&path.join("type")).await? else {
        return Ok(None);
    };
    let online = read_trimmed(&path.join("online"))
        .await?
        .map(|value| value == "1");
    let status = read_trimmed(&path.join("status")).await?;
    Ok(Some(PowerSupply {
        kind,
        online,
        status,
    }))
}

/// A file's trimmed contents; `None` when it does not exist.
async fn read_trimmed(path: &Path) -> std::io::Result<Option<String>> {
    match tokio::fs::read_to_string(path).await {
        Ok(contents) => Ok(Some(contents.trim().to_string())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// On battery when every mains adapter reports offline; on AC when one is
/// online. Without any mains adapter, a discharging battery means battery
/// and a charging or full one means a charger; otherwise unknown.
pub fn supplies_on_battery(supplies: &[PowerSupply]) -> Option<bool> {
    let mains: Vec<Option<bool>> = supplies
        .iter()
        .filter(|supply| supply.kind == "Mains")
        .map(|supply| supply.online)
        .collect();
    if mains.contains(&Some(true)) {
        return Some(false);
    }
    if !mains.is_empty() && mains.iter().all(|online| *online == Some(false)) {
        return Some(true);
    }
    if !mains.is_empty() {
        return None;
    }
    let statuses: Vec<&str> = supplies
        .iter()
        .filter(|supply| supply.kind == "Battery")
        .filter_map(|supply| supply.status.as_deref())
        .collect();
    if statuses.contains(&"Discharging") {
        return Some(true);
    }
    if statuses
        .iter()
        .any(|status| matches!(*status, "Charging" | "Full" | "Not charging"))
    {
        return Some(false);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shared::test_tracing::capture_warnings;

    #[test]
    fn pmset_names_the_power_source() {
        let ac = "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged;";
        let battery = "Now drawing from 'Battery Power'\n -InternalBattery-0\t80%; discharging;";
        let desktop = "Now drawing from 'AC Power'\n";
        assert_eq!(pmset_on_battery(ac), Some(false));
        assert_eq!(pmset_on_battery(battery), Some(true));
        assert_eq!(pmset_on_battery(desktop), Some(false));
        assert_eq!(
            pmset_on_battery("Now drawing from 'UPS Power'"),
            Some(false)
        );
        assert_eq!(pmset_on_battery(""), None);
        assert_eq!(pmset_on_battery("something else"), None);
    }

    fn supply(kind: &str, online: Option<bool>) -> PowerSupply {
        PowerSupply {
            kind: kind.into(),
            online,
            status: None,
        }
    }

    fn battery(status: &str) -> PowerSupply {
        PowerSupply {
            status: Some(status.into()),
            ..supply("Battery", None)
        }
    }

    #[test]
    fn without_a_mains_adapter_the_battery_status_decides() {
        let usb_c = supply("USB", Some(true));
        assert_eq!(
            supplies_on_battery(&[usb_c.clone(), battery("Discharging")]),
            Some(true)
        );
        assert_eq!(
            supplies_on_battery(&[usb_c.clone(), battery("Charging")]),
            Some(false)
        );
        assert_eq!(supplies_on_battery(&[battery("Full")]), Some(false));
        assert_eq!(supplies_on_battery(&[battery("Unknown")]), None);
        // A mains adapter, when there is one, still decides.
        assert_eq!(
            supplies_on_battery(&[supply("Mains", Some(true)), battery("Discharging")]),
            Some(false)
        );
    }

    #[test]
    fn mains_adapters_decide_on_linux() {
        let battery = supply("Battery", None);
        let plugged = [supply("Mains", Some(true)), battery.clone()];
        let unplugged = [supply("Mains", Some(false)), battery.clone()];
        let two = [supply("Mains", Some(false)), supply("Mains", Some(true))];
        assert_eq!(supplies_on_battery(&plugged), Some(false));
        assert_eq!(supplies_on_battery(&unplugged), Some(true));
        assert_eq!(supplies_on_battery(&two), Some(false));
        assert_eq!(supplies_on_battery(&[battery]), None);
        assert_eq!(supplies_on_battery(&[]), None);
        assert_eq!(supplies_on_battery(&[supply("Mains", None)]), None);
    }

    #[tokio::test]
    async fn the_linux_reader_walks_the_supply_directory() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, kind: &str, online: Option<&str>| {
            let entry = dir.path().join(name);
            std::fs::create_dir(&entry).unwrap();
            std::fs::write(entry.join("type"), format!("{kind}\n")).unwrap();
            if let Some(online) = online {
                std::fs::write(entry.join("online"), format!("{online}\n")).unwrap();
            }
        };
        write("AC", "Mains", Some("0"));
        write("BAT0", "Battery", None);
        assert_eq!(linux_on_battery(dir.path()).await, Some(true));
        std::fs::write(dir.path().join("AC/online"), "1\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        // USB-C only: no mains entry, the battery's status decides.
        std::fs::remove_dir_all(dir.path().join("AC")).unwrap();
        std::fs::write(dir.path().join("BAT0/status"), "Discharging\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(true));
        assert_eq!(linux_on_battery(&dir.path().join("missing")).await, None);
    }

    /// A desktop has no mains entry; a wireless mouse's battery discharging
    /// says nothing about the machine's own power.
    #[tokio::test]
    async fn a_peripheral_battery_is_not_the_machine_on_battery() {
        let dir = tempfile::tempdir().unwrap();
        let mouse = dir.path().join("hidpp_battery_0");
        std::fs::create_dir(&mouse).unwrap();
        std::fs::write(mouse.join("type"), "Battery\n").unwrap();
        std::fs::write(mouse.join("scope"), "Device\n").unwrap();
        std::fs::write(mouse.join("status"), "Discharging\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, None);
        // The machine's own battery still decides.
        let own = dir.path().join("BAT0");
        std::fs::create_dir(&own).unwrap();
        std::fs::write(own.join("type"), "Battery\n").unwrap();
        std::fs::write(own.join("scope"), "System\n").unwrap();
        std::fs::write(own.join("status"), "Charging\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        // Nor does an unplugged tablet's charger (wacom_ac: a Mains supply).
        let tablet = dir.path().join("wacom_ac");
        std::fs::create_dir(&tablet).unwrap();
        std::fs::write(tablet.join("type"), "Mains\n").unwrap();
        std::fs::write(tablet.join("scope"), "Device\n").unwrap();
        std::fs::write(tablet.join("online"), "0\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
    }

    /// A battery that stopped answering (its `status` cannot be read) is
    /// left out and logged; the mains adapter still says AC.
    #[tokio::test]
    async fn an_unreadable_entry_is_logged_and_the_others_still_decide() {
        let dir = tempfile::tempdir().unwrap();
        let ac = dir.path().join("AC");
        std::fs::create_dir(&ac).unwrap();
        std::fs::write(ac.join("type"), "Mains\n").unwrap();
        std::fs::write(ac.join("online"), "1\n").unwrap();
        let battery = dir.path().join("BAT0");
        std::fs::create_dir(&battery).unwrap();
        std::fs::write(battery.join("type"), "Battery\n").unwrap();
        // Unreadable as a file, whoever runs the test (root included).
        std::fs::create_dir(battery.join("status")).unwrap();

        let (_guard, warnings) = capture_warnings();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        let logged = warnings();
        assert!(logged.contains("cannot read a power supply"), "{logged}");
        assert!(logged.contains(&battery.display().to_string()), "{logged}");

        // Still unreadable at the next read: no new warning.
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        assert_eq!(warnings(), logged);

        // Readable, then unreadable again: it warns again.
        std::fs::remove_dir(battery.join("status")).unwrap();
        std::fs::write(battery.join("status"), "Charging\n").unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        std::fs::remove_file(battery.join("status")).unwrap();
        std::fs::create_dir(battery.join("status")).unwrap();
        assert_eq!(linux_on_battery(dir.path()).await, Some(false));
        assert_eq!(warnings().matches("cannot read a power supply").count(), 2);
    }
}
