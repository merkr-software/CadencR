import { AxiosError, type AxiosResponse } from "axios";
import { describe, expect, it } from "vitest";
import type { CloneError } from "@/api/generated";
import {
  cloneErrorFromResponse,
  cloneErrorHint,
  cloneErrorTitle,
  cloneOverallPercent,
  cloneStageLabel,
  cloneTransferLabel,
  genericCloneError,
  startFailureText,
} from "./project-clone";
import { translateUi } from "@/lib/i18n/ui";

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
    // The service's English sentence goes to the details, never the summary.
    expect(generic.raw_output).toContain("invalid remote URL");
    expect(startFailureText().title).toBe("The clone could not start");
  });

  it("summarizes an unknown failure in translated words, not the service's", () => {
    const unknown = {
      ...conflict,
      code: "unknown" as const,
      detail: null,
      message: "The repository could not be cloned.",
      hint: "From the service, in English",
      raw_output: "fatal: the remote end hung up unexpectedly",
    };
    expect(cloneErrorTitle(unknown)).toBe("The repository could not be cloned");
    expect(cloneErrorHint(unknown, "h")).toMatch(/details below/);
    expect(cloneErrorHint(unknown, "h")).not.toContain("From the service");
  });

  it("gives hints by detail, then by code, then the service's own", () => {
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "ssh_key" }, "github.com"),
    ).toContain("ssh-add");
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "ssh_host_key" }, "gitlab.com"),
    ).toContain("ssh -T git@gitlab.com`");
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "ssh_host_key" }, "git.corp:2222"),
    ).toContain("ssh -T -p 2222 git@git.corp`");
    expect(
      cloneErrorHint({ ...conflict, code: "auth_failed", detail: "https_credentials" }, "h"),
    ).toContain("credential helper");
    expect(cloneErrorHint({ ...conflict, code: "disk_full", detail: null }, "h")).toContain(
      "disk space",
    );
    expect(
      cloneErrorHint({ ...conflict, code: "destination_conflict", detail: "unsafe_path" }, "h"),
    ).toMatch(/symbolic link/);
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
    expect(cloneOverallPercent({ stage: "connecting", percent: null })).toBeNull();
    expect(cloneOverallPercent({ stage: "receiving", percent: 0 })).toBe(5);
    expect(cloneOverallPercent({ stage: "receiving", percent: 100 })).toBe(80);
    expect(cloneOverallPercent({ stage: "resolving", percent: 50 })).toBe(86);
    expect(cloneOverallPercent({ stage: "registering", percent: null })).toBe(99);
  });

  it("shows counts, size and rate from numbers only", () => {
    const t = translateUi as Parameters<typeof cloneTransferLabel>[1];
    expect(cloneTransferLabel({ stage: "connecting" }, t)).toBeNull();
    expect(
      cloneTransferLabel(
        {
          stage: "receiving",
          percent: 45,
          done: 450,
          total: 1000,
          received_bytes: 1_258_291,
          bytes_per_second: 2_516_582,
        },
        t,
      ),
    ).toBe("450/1,000 · 1.2 MB · 2.4 MB/s");
  });

  it("labels a stage with its percent", () => {
    expect(cloneStageLabel({ stage: "receiving", percent: 42 })).toBe("Receiving objects · 42%");
    expect(cloneStageLabel({ stage: "connecting", percent: null })).toBe("Connecting to the host…");
  });
});
