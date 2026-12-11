import { AxiosError, type AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";
import type { CloneError } from "@/api/generated";
import {
  cloneErrorFromResponse,
  cloneErrorHint,
  cloneErrorTitle,
  cloneOverallPercent,
  cloneStageLabel,
  genericCloneError,
} from "./project-clone";

const conflict: CloneError = {
  code: "destination_conflict",
  detail: "other_repository",
  message: "The clone folder already holds another repository.",
  hint: "Move or delete that folder, then retry.",
  raw_output: "",
  git_command: "git clone --progress -- git@github.com:o/r.git /d",
};

function axiosFailure(status: number, data: unknown): AxiosError {
  const response = { status, data } as AxiosResponse;
  return new AxiosError("failed", "ERR_BAD_REQUEST", undefined, undefined, response);
}

describe("clone errors from the service", () => {
  it("reads the typed error a refused clone carries", () => {
    const error = axiosFailure(409, {
      error: conflict.message,
      code: "CLONE_DESTINATION_CONFLICT",
      details: conflict,
    });
    expect(cloneErrorFromResponse(error)).toEqual(conflict);
  });

  it("falls back to a generic card for any other failure", () => {
    const error = axiosFailure(400, {
      error: "Bad request: invalid remote URL",
      code: "BAD_REQUEST",
    });
    expect(cloneErrorFromResponse(error)).toBeNull();
    const generic = genericCloneError(error);
    expect(generic.code).toBe("unknown");
    expect(cloneErrorTitle(generic)).toContain("invalid remote URL");
  });

  it("gives hints by detail, then by code, then the service's own", () => {
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "ssh_key" }, "github.com"),
    ).toContain("ssh-add");
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "ssh_host_key" }, "gitlab.com"),
    ).toContain("ssh -T git@gitlab.com");
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "https_credentials" }, "h"),
    ).toContain("credential helper");
    expect(cloneErrorHint({ ...conflict, code: "disk_full", detail: null }, "h")).toContain(
      "disk space",
    );
    expect(
      cloneErrorHint({ ...conflict, code: "unknown", detail: null, hint: "From the service" }, "h"),
    ).toBe("From the service");
  });

  it("titles every code in plain words", () => {
    expect(cloneErrorTitle({ ...conflict, code: "host_unreachable", detail: "dns" })).toMatch(
      /could not be found/,
    );
    expect(cloneErrorTitle({ ...conflict, code: "host_unreachable", detail: "timeout" })).toMatch(
      /timed out/,
    );
    expect(
      cloneErrorTitle({ ...conflict, code: "repository_not_found_or_no_access", detail: null }),
    ).toMatch(/does not exist/);
  });
});

describe("clone progress", () => {
  it("maps each stage onto one steady bar", () => {
    expect(cloneOverallPercent({ stage: "connecting", percent: null, transfer: null })).toBeNull();
    expect(cloneOverallPercent({ stage: "receiving", percent: 0, transfer: null })).toBe(5);
    expect(cloneOverallPercent({ stage: "receiving", percent: 100, transfer: null })).toBe(80);
    expect(cloneOverallPercent({ stage: "resolving", percent: 50, transfer: null })).toBe(86);
    expect(cloneOverallPercent({ stage: "registering", percent: null, transfer: null })).toBe(99);
  });

  it("labels a stage with its percent", () => {
    expect(cloneStageLabel({ stage: "receiving", percent: 42, transfer: null })).toBe(
      "Receiving objects · 42%",
    );
    expect(cloneStageLabel({ stage: "connecting", percent: null, transfer: null })).toBe(
      "Connecting to the host…",
    );
  });
});
