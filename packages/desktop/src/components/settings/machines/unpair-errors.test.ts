import { describe, expect, it } from "vitest";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { unpairRefusal } from "./unpair-errors";

function apiError(status: number, data: unknown): AxiosError {
  const response = {
    status,
    statusText: "",
    headers: {},
    config: { headers: new AxiosHeaders() },
    data,
  } satisfies AxiosResponse;
  return new AxiosError("failed", "ERR_BAD_REQUEST", undefined, undefined, response);
}

describe("unpairRefusal", () => {
  it("reads how many revocations are pending and why they could not be sent", () => {
    const error = apiError(409, {
      code: "MESH_UNPAIR_REVOCATIONS_PENDING",
      error: "refused",
      details: { pending: 3, outcome: "Skipped", error: "no token or address" },
    });
    expect(unpairRefusal(error)).toEqual({ pending: 3, cause: "no token or address" });
  });

  it("still counts a refusal whose details cannot be read", () => {
    const error = apiError(409, { code: "MESH_UNPAIR_REVOCATIONS_PENDING", error: "refused" });
    expect(unpairRefusal(error)).toEqual({ pending: null, cause: null });
  });

  it("is null for any other failure", () => {
    expect(unpairRefusal(apiError(404, { code: "NOT_FOUND", error: "gone" }))).toBeNull();
    expect(unpairRefusal(new Error("network"))).toBeNull();
  });
});
