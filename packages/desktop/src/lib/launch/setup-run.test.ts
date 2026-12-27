import { describe, expect, it } from "vitest";
import {
  latestOutputLine,
  parseRecordedSetupRun,
  parseSetupRun,
  setupCommandReached,
} from "./setup-run";

const COMMANDS = ["pnpm install", "pnpm build", "cp ../.env .", "pnpm build"];

describe("setupCommandReached", () => {
  it("follows the commands the script echoes", () => {
    expect(setupCommandReached(COMMANDS, -1, "(eval):1: shell noise")).toBe(-1);
    expect(setupCommandReached(COMMANDS, -1, "$ pnpm install")).toBe(0);
    expect(setupCommandReached(COMMANDS, 0, "Progress: resolved 12")).toBe(0);
    expect(setupCommandReached(COMMANDS, 0, "$ pnpm build")).toBe(1);
  });

  it("tells a command run twice apart by its place", () => {
    expect(setupCommandReached(COMMANDS, 2, "$ pnpm build")).toBe(3);
  });

  it("reads several lines at once, and goes past one that was lost", () => {
    expect(setupCommandReached(COMMANDS, -1, "$ pnpm install\nok\n$ pnpm build\n…")).toBe(1);
    expect(setupCommandReached(COMMANDS, 0, "$ cp ../.env .")).toBe(2);
  });

  it("finds a command on the line the one before it left open", () => {
    expect(setupCommandReached(COMMANDS, 0, "installed\u001b[?25h$ pnpm build")).toBe(1);
  });

  it("ignores a prompt the output itself prints", () => {
    expect(setupCommandReached(COMMANDS, 0, "$ npm run something-else")).toBe(0);
  });
});

describe("latestOutputLine", () => {
  it("is the last thing printed, without colors", () => {
    expect(latestOutputLine(["one", "\u001b[32mtwo\u001b[0m  ", "", " "])).toBe("two");
    expect(latestOutputLine(["one\n10%\r40%"])).toBe("40%");
    const link = (text: string) => `\u001b]8;;https://a.dev\u001b\\${text}\u001b]8;;\u001b\\`;
    expect(latestOutputLine([`see ${link("the docs")} or ${link("the log")}`])).toBe(
      "see the docs or the log",
    );
  });

  it("is nothing until the command under way prints", () => {
    expect(latestOutputLine([])).toBeNull();
    expect(latestOutputLine(["done", "$ pnpm build"])).toBeNull();
  });
});

describe("a recorded run", () => {
  it("reads the backend's payload", () => {
    const run = { commands: ["pnpm i"], started_at_ms: 10, ended_at_ms: 30, reached: 0 };
    expect(parseRecordedSetupRun(JSON.stringify(run))).toEqual({
      commands: ["pnpm i"],
      startedAtMs: 10,
      endedAtMs: 30,
      reached: 0,
    });
    expect(parseSetupRun({ commands: [], started_at_ms: 10 })?.endedAtMs).toBeNull();
  });

  it("is absent when missing or malformed", () => {
    expect(parseSetupRun(null)).toBeNull();
    expect(parseSetupRun({ commands: "pnpm i" })).toBeNull();
    expect(parseRecordedSetupRun("{")).toBeNull();
    expect(parseRecordedSetupRun(undefined)).toBeNull();
  });
});
