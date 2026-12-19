import { isAxiosError } from "axios";
import { apiErrorCode, apiErrorMessage, isApiErrorBody } from "@/lib/api-errors";
import type { UiTranslator } from "@/lib/i18n/ui";

/** Why pairing failed, and what to do next. */
export interface PairFailure {
  title: string;
  action: string;
  /** The service's own words, for a failure that depends on the other machine. */
  detail: string | null;
}

/**
 * A failed `POST /api/mesh/pair` or `POST /api/mesh/pairing-code` in plain
 * words: each `MESH_PAIR*` / `MESH_PAIRING*` code (see `docs/MESH.md`) says
 * what went wrong and what to do; an unknown failure keeps the service's
 * message.
 */
export function pairFailure(error: unknown, t: UiTranslator): PairFailure {
  const code = apiErrorCode(error);
  const failure = codeFailure(code, t) ?? connectionFailure(code, error, t);
  const remoteSide = code === "MESH_PAIR_UNREACHABLE" || code === "MESH_PAIR_FAILED";
  return { ...failure, detail: remoteSide ? serviceWords(error) : null };
}

/**
 * The service's message, with the underlying cause it attaches as
 * `details.detail` (connection refused, TLS, timeout) when there is one.
 */
function serviceWords(error: unknown): string | null {
  const message = apiErrorMessage(error, "");
  const data: unknown = isAxiosError(error) ? error.response?.data : undefined;
  const details: unknown = isApiErrorBody(data) && "details" in data ? data.details : undefined;
  const cause =
    isApiErrorBody(details) && "detail" in details && typeof details.detail === "string"
      ? details.detail
      : "";
  return [message, cause].filter(Boolean).join(": ") || null;
}

type Described = Omit<PairFailure, "detail">;

/** A code that cannot be used as pasted; `null` for another failure. */
function codeFailure(code: string | null, t: UiTranslator): Described | null {
  switch (code) {
    case "MESH_PAIRING_CODE_MALFORMED":
      return {
        title: t("settings.machines.pairErrors.malformed.title", "This is not a machine code"),
        action: t(
          "settings.machines.pairErrors.malformed.action",
          "Copy the whole code again: it starts with cadencr-machine:. A phone pairing link does not work here.",
        ),
      };
    case "MESH_PAIRING_CODE_VERSION":
      return {
        title: t(
          "settings.machines.pairErrors.version.title",
          "The code comes from another CadencR version",
        ),
        action: t(
          "settings.machines.pairErrors.version.action",
          "Update CadencR on both machines to the same version, then make a new code.",
        ),
      };
    case "MESH_PAIRING_CODE_INVALID":
      return {
        title: t("settings.machines.pairErrors.invalid.title", "The code was used or has expired"),
        action: t(
          "settings.machines.pairErrors.invalid.action",
          "A code works once, for 10 minutes. Make a new one on the other machine and paste it here.",
        ),
      };
    case "MESH_PAIR_SELF":
      return {
        title: t("settings.machines.pairErrors.self.title", "This code is this machine's own"),
        action: t(
          "settings.machines.pairErrors.self.action",
          "Make the code on the other machine, then paste it here.",
        ),
      };
    case "MESH_PAIR_INVALID_MACHINE":
      return {
        title: t("settings.machines.pairErrors.invalidMachine.title", "The code is damaged"),
        action: t(
          "settings.machines.pairErrors.invalidMachine.action",
          "It names a machine CadencR cannot use. Make a new code on the other machine.",
        ),
      };
    default:
      return null;
  }
}

/** The machines could not reach or accept each other, or something unknown. */
function connectionFailure(code: string | null, error: unknown, t: UiTranslator): Described {
  switch (code) {
    case "MESH_PAIR_UNREACHABLE":
      return {
        title: t(
          "settings.machines.pairErrors.unreachable.title",
          "The other machine can't be reached",
        ),
        action: t(
          "settings.machines.pairErrors.unreachable.action",
          "Check that its remote access is on and that both machines share a network or a tunnel, then try again.",
        ),
      };
    case "MESH_PAIR_IDENTITY_MISMATCH":
      return {
        title: t(
          "settings.machines.pairErrors.identity.title",
          "Another machine answered at that address",
        ),
        action: t(
          "settings.machines.pairErrors.identity.action",
          "Its certificate or identifier is not the one in the code. Make a new code on the machine you want, from that machine.",
        ),
      };
    case "MESH_PAIR_FAILED":
      return {
        title: t("settings.machines.pairErrors.failed.title", "The other machine refused"),
        action: t(
          "settings.machines.pairErrors.failed.action",
          "Make a new code on the other machine and try again. If it refuses again, update CadencR on both machines.",
        ),
      };
    case "MESH_PAIRING_REMOTE_DISABLED":
      return {
        title: t("settings.machines.pairErrors.remoteOff.title", "Remote access is off"),
        action: t(
          "settings.machines.pairErrors.remoteOff.action",
          "Turn on remote access so the other machine can reach this one.",
        ),
      };
    case "MESH_GATE_CLOSED":
      return {
        title: t("settings.machines.pairErrors.starting.title", "This machine is starting up"),
        action: t(
          "settings.machines.pairErrors.starting.action",
          "It is catching up with its machines. Try again in a moment.",
        ),
      };
    default:
      return {
        title: t("settings.machines.pairErrors.unknown.title", "Pairing failed"),
        action: apiErrorMessage(error, t("settings.machines.unknownError", "unknown error")),
      };
  }
}
