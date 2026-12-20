import { describe, expect, it } from "vitest";
import { promptEditorSyntax } from "./prompt-command-syntax";

const COMMANDS = [
  { name: "compact", description: "", kind: "command" as const },
  { name: "pdf", description: "", kind: "skill" as const },
];

describe("promptEditorSyntax", () => {
  it("takes a command only where its menu would offer it", () => {
    const { isCommand } = promptEditorSyntax(COMMANDS, {
      slashCommandPlacement: "prompt_start",
      skillReferenceTrigger: "dollar",
      userShell: true,
    });
    expect(isCommand("compact", "/", true)).toBe(true);
    expect(isCommand("compact", "/", false)).toBe(false);
    expect(isCommand("pdf", "$", false)).toBe(true);
    expect(isCommand("pdf", "/", true)).toBe(false);
    expect(isCommand("unknown", "/", true)).toBe(false);
  });

  it("knows no command before the catalog arrives", () => {
    const { isCommand } = promptEditorSyntax(undefined, {
      slashCommandPlacement: "anywhere",
      skillReferenceTrigger: "slash",
      userShell: false,
    });
    expect(isCommand("compact", "/", true)).toBe(false);
  });
});
