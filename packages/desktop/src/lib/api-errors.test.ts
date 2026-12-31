import { beforeEach, describe, expect, it, vi } from "vitest";
import { AxiosError, AxiosHeaders } from "axios";
import {
  apiErrorMessage,
  isUnanswered,
  retryUnlessRefusedForSize,
  retryUnlessSearchRootUnreadable,
  toastError,
} from "./api-errors";

const toastErrorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastErrorMock } }));

describe("apiErrorMessage", () => {
  it("uses backend JSON error messages from Axios errors", () => {
    const err = {
      isAxiosError: true,
      response: { data: { error: "Bad request: target branch worktree has uncommitted changes" } },
    };

    expect(apiErrorMessage(err, "Fallback")).toBe(
      "Bad request: target branch worktree has uncommitted changes",
    );
  });

  it("falls back to Error messages when there is no backend JSON error", () => {
    expect(apiErrorMessage(new Error("network down"), "Fallback")).toBe("network down");
  });

  it("says in the interface's words that the searched folder can't be read", () => {
    const err = {
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          error: "Can't list files: the project folder no longer exists",
          code: "FILE_SEARCH_ROOT_UNREADABLE",
        },
      },
    };

    expect(apiErrorMessage(err, "Fallback")).toBe("The project folder can't be read");
  });

  it("uses the fallback when no useful message is available", () => {
    expect(apiErrorMessage({ isAxiosError: true, response: { data: {} } }, "Fallback")).toBe(
      "Fallback",
    );
  });
});

describe("toastError", () => {
  beforeEach(() => toastErrorMock.mockReset());

  it("surfaces the resolved backend message as a toast", () => {
    toastError(
      { isAxiosError: true, response: { data: { error: "worktree has uncommitted changes" } } },
      "Fallback",
    );

    expect(toastErrorMock).toHaveBeenCalledWith("worktree has uncommitted changes", {
      scope: undefined,
    });
  });

  it("surfaces the fallback when the error carries no useful message", () => {
    toastError({}, "Something went wrong");

    expect(toastErrorMock).toHaveBeenCalledWith("Something went wrong", { scope: undefined });
  });
});

describe("retryUnlessRefusedForSize", () => {
  const refused = (code: string) => ({
    isAxiosError: true,
    response: { status: 413, data: { error: "too large", code } },
  });

  it("retries other failures once, like the app default", () => {
    expect(retryUnlessRefusedForSize(0, new Error("network down"))).toBe(true);
    expect(retryUnlessRefusedForSize(0, refused("INTERNAL_ERROR"))).toBe(true);
    expect(retryUnlessRefusedForSize(1, refused("INTERNAL_ERROR"))).toBe(false);
  });

  it("never retries a diff or file refused for its size", () => {
    expect(retryUnlessRefusedForSize(0, refused("DIFF_TOO_LARGE"))).toBe(false);
    expect(retryUnlessRefusedForSize(0, refused("FILE_TOO_LARGE"))).toBe(false);
  });
});

describe("retryUnlessSearchRootUnreadable", () => {
  const refused = (code: string) => ({
    isAxiosError: true,
    response: { status: 409, data: { error: "refused", code } },
  });

  it("retries other failures once, like the app default", () => {
    expect(retryUnlessSearchRootUnreadable(0, new Error("network down"))).toBe(true);
    expect(retryUnlessSearchRootUnreadable(0, refused("INTERNAL_ERROR"))).toBe(true);
    expect(retryUnlessSearchRootUnreadable(1, new Error("network down"))).toBe(false);
  });

  it("never retries a root folder that can't be read: the answer would not change", () => {
    expect(retryUnlessSearchRootUnreadable(0, refused("FILE_SEARCH_ROOT_UNREADABLE"))).toBe(false);
  });
});

describe("isUnanswered", () => {
  function answered(status: number, data: unknown): AxiosError {
    const config = { headers: new AxiosHeaders() };
    const response = { data, status, statusText: "", headers: {}, config };
    return new AxiosError(`status ${status}`, "ERR_BAD_RESPONSE", config, null, response);
  }

  it.each([
    ["no network", new AxiosError("Network Error", "ERR_NETWORK")],
    ["a request that timed out", new AxiosError("timeout of 30000ms exceeded", "ECONNABORTED")],
    ["a tunnel that can't reach the service", answered(502, "<html>Bad gateway</html>")],
  ])("holds for %s", (_name, error) => {
    expect(isUnanswered(error)).toBe(true);
  });

  it.each([
    ["the service's own refusal", answered(503, { error: "busy", code: "SERVICE_UNAVAILABLE" })],
    ["a failure of the service", answered(500, { error: "boom", code: "INTERNAL" })],
    ["a cancelled request", new AxiosError("canceled", "ERR_CANCELED")],
    ["anything else", new Error("Network Error")],
  ])("not for %s", (_name, error) => {
    expect(isUnanswered(error)).toBe(false);
  });
});
