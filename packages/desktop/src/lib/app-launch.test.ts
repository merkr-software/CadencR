// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { APP_VERSION } from "@/lib/app-version";
const LAST_SEEN_VERSION_KEY = "cadencr.lastSeenAppVersion";
import { classifyLaunch, readAppLaunch, recordAppLaunch } from "./app-launch";

describe("classifyLaunch", () => {
  it("reads a device with no recorded version as its first launch", () => {
    expect(classifyLaunch(null, "1.2.0")).toEqual({ kind: "first" });
    expect(classifyLaunch("", "1.2.0")).toEqual({ kind: "first" });
  });

  it("reads a different recorded version as an update from it", () => {
    expect(classifyLaunch("1.1.0", "1.2.0")).toEqual({
      kind: "updated",
      previousVersion: "1.1.0",
    });
  });

  it("reads the same version as a plain restart", () => {
    expect(classifyLaunch("1.2.0", "1.2.0")).toEqual({ kind: "same" });
  });
});

describe("readAppLaunch / recordAppLaunch", () => {
  afterEach(() => localStorage.clear());

  it("only turns into a restart once the running version is recorded", () => {
    localStorage.setItem(LAST_SEEN_VERSION_KEY, "0.0.1-old");
    expect(readAppLaunch()).toEqual({ kind: "updated", previousVersion: "0.0.1-old" });
    expect(readAppLaunch().kind).toBe("updated");

    recordAppLaunch();
    expect(localStorage.getItem(LAST_SEEN_VERSION_KEY)).toBe(APP_VERSION);
    expect(readAppLaunch()).toEqual({ kind: "same" });
  });
});
