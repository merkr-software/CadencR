/** `exec.run`: one of the programs listed in `tab.json` `commands`. */
export interface ExecRunParams {
  program: string;
  args?: string[];
  /** 1 ms – 120 s; 30 s when omitted. */
  timeoutMs?: number;
}

/** A finished command. A non-zero exit is a result, not an error. */
export interface ExecRunResult {
  /** `null` when the process was ended by a signal. */
  exitCode: number | null;
  success: boolean;
  /** UTF-8, at most 1 MiB per stream. */
  stdout: string;
  stderr: string;
  durationMs: number;
}

/** `exec.start`: one of the page's commands declared `long_running`. */
export interface ExecStartParams {
  program: string;
  args?: string[];
}

/** Why a process is no longer running. `revoked`: the page was turned off or
 *  its permissions changed; `quit`: Cadencr quit; `stop_failed`: part of what
 *  it started survived being killed and may still run. */
export type ExecProcessEnd =
  | "exited"
  | "stopped_by_page"
  | "stopped_by_user"
  | "revoked"
  | "quit"
  | "stop_failed";

/** A command a page keeps running, or one that recently ended. */
export interface ExecProcess {
  id: string;
  program: string;
  args: string[];
  pid: number;
  state: "running" | "stopping" | "exited";
  /** RFC 3339. */
  startedAt: string;
  endedAt: string | null;
  endReason: ExecProcessEnd | null;
  /** `null` while it runs, and when a signal ended it. */
  exitCode: number | null;
  /** The last lines it wrote, stdout and stderr together, oldest first: at most
   *  200, and 32 KiB. */
  output: string[];
}
