/**
 * One run of the project's setup commands, as the backend records it, and how
 * far its output says it is.
 */
import { z } from "zod";
import { stripAnsi } from "@/lib/ansi-to-html";

const setupRunSchema = z.object({
  commands: z.array(z.string()),
  started_at_ms: z.number(),
  ended_at_ms: z.number().nullish(),
  reached: z.number().nullish(),
});

export interface WorktreeSetupRun {
  commands: readonly string[];
  /** Server clock, epoch ms. */
  startedAtMs: number;
  endedAtMs: number | null;
  /**
   * Index of the last command started, once the backend read the whole log for
   * it: only the end of a long log gets here.
   */
  reached?: number;
}

/** The run in an event's payload; null when it is missing or malformed. */
export function parseSetupRun(value: unknown): WorktreeSetupRun | null {
  const parsed = setupRunSchema.safeParse(value);
  if (!parsed.success) return null;
  return {
    commands: parsed.data.commands,
    startedAtMs: parsed.data.started_at_ms,
    endedAtMs: parsed.data.ended_at_ms ?? null,
    reached: parsed.data.reached ?? undefined,
  };
}

/** The run recorded in the feature's settings, as JSON. */
export function parseRecordedSetupRun(json: string | null | undefined): WorktreeSetupRun | null {
  if (!json) return null;
  try {
    return parseSetupRun(JSON.parse(json));
  } catch {
    return null;
  }
}

/**
 * Index of the last command `output`, the lines printed since `reached`, says
 * has started. The setup script prints `$ <command>` before each one: at the
 * end of a line, which a command that left its own open may have started. A
 * line lost on the way does not stall it: a command is looked for past the one
 * reached, not only right after it.
 */
export function setupCommandReached(
  commands: readonly string[],
  reached: number,
  output: string,
): number {
  if (!output.includes("$ ")) return reached;
  let current = reached;
  for (const line of output.split("\n")) {
    if (!line.includes("$ ")) continue;
    const text = line.trimEnd();
    const next = commands.findIndex(
      (command, index) => index > current && text.endsWith(`$ ${command}`),
    );
    if (next !== -1) current = next;
  }
  return current;
}

/**
 * The latest thing a command printed, on one line without its colors. Null
 * when the last line only announces the command.
 */
export function latestOutputLine(output: readonly string[]): string | null {
  for (let index = output.length - 1; index >= 0; index -= 1) {
    const lines = output[index].split("\n");
    for (let at = lines.length - 1; at >= 0; at -= 1) {
      // A progress bar rewrites its line: what follows the last return shows.
      const shown = stripAnsi(lines[at]).trimEnd().split("\r").at(-1)?.trim();
      if (!shown) continue;
      return shown.startsWith("$ ") ? null : shown;
    }
  }
  return null;
}
