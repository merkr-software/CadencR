// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { toast } from "@/lib/toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SlashCommand } from "@/lib/slash-command";
import { useSlashCommand } from "./useSlashCommand";

const COMMANDS: SlashCommand[] = [
  { name: "commit", description: "Create a git commit", kind: "command" },
];
const STORAGE_KEY = "cadencr.composer.recent-commands.v1";

function open(overrides: Partial<Parameters<typeof useSlashCommand>[0]> = {}) {
  return renderHook(() =>
    useSlashCommand({
      commands: COMMANDS,
      query: "",
      atPromptStart: true,
      isLoading: false,
      error: null,
      ...overrides,
    }),
  ).result.current;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("useSlashCommand", () => {
  it("is closed while no command is typed", () => {
    expect(open({ query: null })).toMatchObject({ isOpen: false, items: [] });
  });

  it("lists nothing while loading, so nothing can be picked", () => {
    expect(open({ isLoading: true })).toMatchObject({ isOpen: true, phase: "pending", items: [] });
  });

  it("fails only when the error leaves nothing to pick", () => {
    expect(open({ error: "timed out" }).phase).toBe("ready");
    expect(open({ error: "timed out", commands: [] })).toMatchObject({
      isOpen: true,
      phase: "failed",
    });
  });

  it("preselects a description match only where / can only mean a command", () => {
    expect(open({ query: "git" }).preselect).toBe(true);
    expect(open({ query: "git", atPromptStart: false }).preselect).toBe(false);
    expect(open({ query: "com", atPromptStart: false }).preselect).toBe(true);
  });

  it.each([
    ["nope", true, true],
    ["50", false, false],
    ["etc/hosts", true, false],
  ])("says %j matches no command only where one is asked for", (query, atPromptStart, isOpen) => {
    expect(open({ query, atPromptStart })).toMatchObject({ isOpen, items: [] });
  });

  it("reports unreadable recent commands once and still lists", () => {
    const error = vi.spyOn(toast, "error");
    localStorage.setItem(STORAGE_KEY, "{oops");
    expect(open().items).toHaveLength(1);
    open();
    expect(error).toHaveBeenCalledOnce();
  });

  it("reports a recent command it can't store", () => {
    const error = vi.spyOn(toast, "error");
    const picker = open();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    picker.recordUse("commit");
    expect(error).toHaveBeenCalledWith(expect.any(String), { description: "quota" });
  });
});
