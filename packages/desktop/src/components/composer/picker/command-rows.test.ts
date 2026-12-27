// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import type { SlashCommand, SlashCommandKind } from "@/lib/slash-command";
import { commandRows } from "./command-rows";
import { readRecentCommands, recordRecentCommand } from "./recent-commands";

function command(name: string, kind: SlashCommandKind, description = ""): SlashCommand {
  return { name, kind, description };
}

const COMMANDS = [
  command("compact", "command", "Free up context"),
  command("anthropic-skills:docx", "skill", "Word documents"),
  command("cadencr:review", "cadencr", "Spawn a reviewer"),
  command("plan", "skill", "Write a plan"),
];

function summary(rows: ReturnType<typeof commandRows>): string[] {
  return rows.map((row) => `${row.group}/${row.label}`);
}

describe("commandRows", () => {
  it("groups as recent, Cadencr, skills, commands, each command once", () => {
    expect(summary(commandRows(COMMANDS, "", ["plan", "gone"]))).toEqual([
      "recent/plan",
      "cadencr/review",
      "skill/docx",
      "command/compact",
    ]);
  });

  it("shows at most three recent commands", () => {
    const recent = commandRows(
      COMMANDS,
      "",
      COMMANDS.map(({ name }) => name),
    ).filter((row) => row.group === "recent");
    expect(recent).toHaveLength(3);
  });

  it("drops the namespace its logo says and keeps the others", () => {
    const namespaces = commandRows(COMMANDS, "", []).map((row) => row.namespace);
    expect(namespaces).toEqual([null, "anthropic-skills", null, null]);
  });

  it("ranks exact and prefix name matches before description-only matches", () => {
    const rows = commandRows(
      [
        command("first", "command", "Contains brainstorm in description"),
        command("superpowers:brainstorming", "command"),
        command("brainstorm", "command"),
      ],
      "brain",
      [],
    );
    expect(rows.map((row) => row.command.name)).toEqual([
      "brainstorm",
      "superpowers:brainstorming",
      "first",
    ]);
    expect(rows.map((row) => row.namesCommand)).toEqual([true, true, false]);
  });

  it("emphasises the matched part of the name, also when typed with its namespace", () => {
    expect(commandRows(COMMANDS, "view", [])[0]?.ranges).toEqual([[2, 6]]);
    expect(commandRows(COMMANDS, "cadencr:rev", [])[0]?.ranges).toEqual([[0, 3]]);
    expect(commandRows(COMMANDS, "anthropic", [])[0]?.ranges).toEqual([]);
    expect(commandRows(COMMANDS, "word", [])[0]?.ranges).toEqual([]);
  });

  it("caps nothing", () => {
    const many = Array.from({ length: 90 }, (_, index) => command(`c${index}`, "command"));
    expect(commandRows(many, "", [])).toHaveLength(90);
    expect(commandRows(many, "c", [])).toHaveLength(90);
  });
});

describe("recent commands", () => {
  it("keeps the last use first, once", () => {
    localStorage.clear();
    for (const name of ["plan", "compact", "plan"]) recordRecentCommand(name);
    expect(readRecentCommands()).toEqual({ names: ["plan", "compact"], error: null });
  });
});
