import { describe, expect, it } from "vitest";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { uiI18n } from "@/lib/i18n/ui";
import { pairFailure } from "./pair-errors";

const t = uiI18n.getFixedT(null, "ui");

function apiError(status: number, code: string, error: string, details?: object): AxiosError {
  const response = {
    status,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
    data: { code, error, details },
  } satisfies AxiosResponse;
  return new AxiosError(error, "ERR_BAD_RESPONSE", undefined, undefined, response);
}

describe("pairFailure", () => {
  it.each([
    ["MESH_PAIRING_CODE_MALFORMED", 400, "This is not a machine code", /cadencr-machine:/],
    [
      "MESH_PAIRING_CODE_VERSION",
      400,
      "The code comes from another CadencR version",
      /same version/,
    ],
    ["MESH_PAIRING_CODE_INVALID", 400, "The code was used or has expired", /Make a new one/],
    ["MESH_PAIR_SELF", 400, "This code is this machine's own", /on the other machine/],
    ["MESH_PAIR_INVALID_MACHINE", 400, "The code is damaged", /new code/],
    ["MESH_PAIR_UNREACHABLE", 502, "The other machine can't be reached", /remote access is on/],
    ["MESH_PAIR_IDENTITY_MISMATCH", 502, "Another machine answered at that address", /certificate/],
    ["MESH_PAIR_FAILED", 502, "The other machine refused", /new code/],
    ["MESH_PAIRING_REMOTE_DISABLED", 409, "Remote access is off", /Turn on remote access/],
    ["MESH_GATE_CLOSED", 503, "This machine is starting up", /in a moment/],
  ])("maps %s to its message and next step", (code, status, title, action) => {
    const failure = pairFailure(apiError(status, code, "service words"), t);
    expect(failure.title).toBe(title);
    expect(failure.action).toMatch(action);
  });

  it("keeps the service's words only when the other machine is involved", () => {
    const unreachable = apiError(502, "MESH_PAIR_UNREACHABLE", "Cannot reach box at https://x");
    expect(pairFailure(unreachable, t).detail).toBe("Cannot reach box at https://x");
    expect(pairFailure(apiError(400, "MESH_PAIR_SELF", "self"), t).detail).toBeNull();
  });

  it("adds the cause the service attaches to an unreachable machine", () => {
    const refused = apiError(502, "MESH_PAIR_UNREACHABLE", "Cannot reach box at https://x", {
      detail: "tcp connect error: Connection refused",
    });
    expect(pairFailure(refused, t).detail).toBe(
      "Cannot reach box at https://x: tcp connect error: Connection refused",
    );
  });

  it("reports an unknown failure in the service's words", () => {
    const failure = pairFailure(apiError(500, "SOMETHING_ELSE", "database is locked"), t);
    expect(failure.title).toBe("Pairing failed");
    expect(failure.action).toBe("database is locked");
  });
});
