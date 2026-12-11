//! `cadencr pair --machine` / `cadencr pair --join <CODE>`: pair the running
//! `cadencr serve` with another CadencR machine (desktop app or headless).

use serde_json::json;

use super::connection::Connection;
use super::service_api::ServiceApi;
use super::{block_on, emit, say};
use crate::Diagnostic;

/// Print a one-time code to paste on the other machine.
pub(super) fn print_code(json: bool) -> Result<Option<String>, Diagnostic> {
    let api = api()?;
    let code = block_on(api.machine_pairing_code())??;
    if json {
        emit(&json!({ "ok": true, "code": "MACHINE_PAIRING_CODE", "pairing": code }))?;
        return Ok(None);
    }
    let minutes = code.expires_in_secs.div_ceil(60);
    say(&format!(
        "Paste this code on the other machine within {minutes} min \
         (Settings › Machines, or `cadencr pair --join <CODE>`):"
    ))?;
    say(&format!("  {}", code.code))?;
    say(&format!(
        "It pairs with {} (certificate {}).",
        code.name, code.fingerprint
    ))?;
    Ok(None)
}

/// Pair this machine with the machine whose code was given.
pub(super) fn join(code: &str, json: bool) -> Result<Option<String>, Diagnostic> {
    let api = api()?;
    let machine = block_on(api.join_machine(code))??;
    if json {
        emit(&json!({ "ok": true, "code": "MACHINE_PAIRED", "machine": machine }))?;
        return Ok(None);
    }
    say(&format!("Paired with {} ({}).", machine.name, machine.id))?;
    Ok(None)
}

fn api() -> Result<ServiceApi, Diagnostic> {
    let connection = Connection::require()?;
    ServiceApi::new(connection.base_url(), connection.token)
}
